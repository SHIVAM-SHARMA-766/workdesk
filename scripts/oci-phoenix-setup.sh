#!/usr/bin/env bash
# One-time OCI changes in the Phoenix tenancy (profile oci-phoenix). Idempotent.
#   1. NSG "workdesk-web" allowing TCP 80/443 from anywhere, attached to e2-micro-1's VNIC
#      (keeps the shared ampere-subnet security list untouched).
#   2. Private bucket "workdesk-backups" with lifecycle: delete after 30 days.
#   3. Write-only pre-authenticated request (PAR) for backups, valid 1 year.
#      Prints the PAR URL once — put it in /etc/workdesk/backup.env and ~/shivam/creds/.env.
#
# All resources are Always Free. These live outside Terraform because the Phoenix
# tenancy was hand-built by the capacity hunt; import into infra/stacks when a
# Phoenix stack exists.
set -euo pipefail
export SUPPRESS_LABEL_WARNING=True
o() { oci --profile oci-phoenix "$@"; }

T=$(sed -n '/^\[oci-phoenix\]/,/^\[/p' ~/.oci/config | grep -E '^tenancy' | cut -d= -f2 | tr -d ' ')
IID=$(o compute instance list -c "$T" --display-name e2-micro-1 --lifecycle-state RUNNING --query 'data[0].id' --raw-output)
VNIC=$(o compute vnic-attachment list -c "$T" --instance-id "$IID" --query 'data[0]."vnic-id"' --raw-output)
SUB=$(o network vnic get --vnic-id "$VNIC" --query 'data."subnet-id"' --raw-output)
VCN=$(o network subnet get --subnet-id "$SUB" --query 'data."vcn-id"' --raw-output)

echo "==> NSG workdesk-web"
NSG=$(o network nsg list -c "$T" --vcn-id "$VCN" --display-name workdesk-web --query 'data[0].id' --raw-output 2>/dev/null || true)
if [ -z "$NSG" ] || [ "$NSG" = "None" ]; then
  NSG=$(o network nsg create -c "$T" --vcn-id "$VCN" --display-name workdesk-web --wait-for-state AVAILABLE --query 'data.id' --raw-output)
  o network nsg rules add --nsg-id "$NSG" --security-rules '[
    {"direction":"INGRESS","protocol":"6","source":"0.0.0.0/0","sourceType":"CIDR_BLOCK","description":"HTTP (ACME + redirect)","tcpOptions":{"destinationPortRange":{"min":80,"max":80}}},
    {"direction":"INGRESS","protocol":"6","source":"0.0.0.0/0","sourceType":"CIDR_BLOCK","description":"HTTPS","tcpOptions":{"destinationPortRange":{"min":443,"max":443}}}
  ]' >/dev/null
fi
CUR=$(o network vnic get --vnic-id "$VNIC" --query 'data."nsg-ids"' --raw-output | tr -d '[]" \n')
case ",$CUR," in
  *",$NSG,"*) echo "    already attached";;
  *) IDS=$(printf '%s\n' "$NSG" ${CUR//,/ } | jq -R . | jq -sc .)
     o network vnic update --vnic-id "$VNIC" --nsg-ids "$IDS" --force >/dev/null
     echo "    attached to e2-micro-1";;
esac

echo "==> bucket workdesk-backups"
NS=$(o os ns get --query data --raw-output)
if ! o os bucket get --bucket-name workdesk-backups >/dev/null 2>&1; then
  o os bucket create -c "$T" --name workdesk-backups --public-access-type NoPublicAccess --storage-tier Standard >/dev/null
fi
# Lifecycle rules run as the Object Storage service itself, which needs an IAM grant.
REGION_ID=$(sed -n '/^\[oci-phoenix\]/,/^\[/p' ~/.oci/config | grep -E '^region' | cut -d= -f2 | tr -d ' ')
POL=$(o iam policy list -c "$T" --name workdesk-objectstorage-lifecycle --query 'data[0].id' --raw-output 2>/dev/null || true)
if [ -z "$POL" ] || [ "$POL" = "None" ]; then
  o iam policy create -c "$T" --name workdesk-objectstorage-lifecycle \
    --description "Let Object Storage apply lifecycle rules (workdesk backups retention)" \
    --statements "[\"Allow service objectstorage-$REGION_ID to manage object-family in tenancy\"]" >/dev/null
  echo "    created IAM policy workdesk-objectstorage-lifecycle; waiting for it to propagate"
  sleep 30 # IAM is eventually consistent
fi
o os object-lifecycle-policy put --bucket-name workdesk-backups --force --items '[
  {"name":"expire-daily","action":"DELETE","timeAmount":30,"timeUnit":"DAYS","isEnabled":true,
   "objectNameFilter":{"inclusionPrefixes":["daily/"]}}
]' >/dev/null

echo "==> write-only PAR (1 year)"
EXP=$(date -u -d '+365 days' +%Y-%m-%dT%H:%M:%SZ)
URI=$(o os preauth-request create --bucket-name workdesk-backups --name "workdesk-backup-$(date -u +%Y%m%d)" \
  --access-type AnyObjectWrite --time-expires "$EXP" --query 'data."access-uri"' --raw-output)
REGION=$(sed -n '/^\[oci-phoenix\]/,/^\[/p' ~/.oci/config | grep -E '^region' | cut -d= -f2 | tr -d ' ')
echo
echo "BACKUP_PAR_URL=https://objectstorage.$REGION.oraclecloud.com$URI"
echo
echo "Expires $EXP. Namespace: $NS. Put the line above in /etc/workdesk/backup.env on the VM and in ~/shivam/creds/.env."
