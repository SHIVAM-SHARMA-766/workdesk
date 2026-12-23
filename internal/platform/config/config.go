// Package config loads runtime configuration from environment variables.
package config

import (
	"encoding/base64"
	"errors"
	"fmt"
	"net/netip"
	"os"
	"strconv"
	"strings"
	"time"
)

type Config struct {
	Env         string // "dev" or "prod"
	Addr        string // listen address, e.g. 127.0.0.1:8080
	DatabaseURL string
	// MasterKey encrypts secrets at rest (TOTP seeds, mailbox passwords, API keys).
	MasterKey []byte
	// PublicURL is the externally visible base URL, e.g. https://desk.dev2ops.in
	PublicURL string
	// SecureCookies sets the Secure flag on cookies. Defaults to true unless Env=dev.
	SecureCookies bool
	// TrustedProxies are peers whose X-Forwarded-For header is believed.
	TrustedProxies []netip.Prefix
	// AllowedIPs, when non-empty, restricts all access to these networks.
	AllowedIPs []netip.Prefix
	// WebhooksPrivate lets webhooks reach private networks, loopback and
	// plain http (WORKDESK_WEBHOOKS_PRIVATE; on by default in dev).
	WebhooksPrivate bool

	// DataDir holds attachments and other blobs (files/ subdirectory).
	DataDir string

	SessionTTL     time.Duration
	SessionIdleTTL time.Duration
	LogLevel       string
}

func Load() (*Config, error) {
	c := &Config{
		Env:            get("WORKDESK_ENV", "prod"),
		Addr:           get("WORKDESK_ADDR", "127.0.0.1:8080"),
		DatabaseURL:    os.Getenv("WORKDESK_DATABASE_URL"),
		PublicURL:      strings.TrimRight(get("WORKDESK_PUBLIC_URL", "http://localhost:8080"), "/"),
		LogLevel:       get("WORKDESK_LOG_LEVEL", "info"),
		SessionTTL:     30 * 24 * time.Hour,
		SessionIdleTTL: 7 * 24 * time.Hour,
	}
	var errs []error

	if c.DatabaseURL == "" {
		errs = append(errs, errors.New("WORKDESK_DATABASE_URL is required"))
	}

	if raw := os.Getenv("WORKDESK_MASTER_KEY"); raw == "" {
		errs = append(errs, errors.New("WORKDESK_MASTER_KEY is required (32 random bytes, base64; generate with: openssl rand -base64 32)"))
	} else if k, err := base64.StdEncoding.DecodeString(raw); err != nil || len(k) != 32 {
		errs = append(errs, errors.New("WORKDESK_MASTER_KEY must be 32 bytes encoded as standard base64"))
	} else {
		c.MasterKey = k
	}

	c.DataDir = get("WORKDESK_DATA_DIR", "/var/lib/workdesk")
	if c.Env == "dev" && os.Getenv("WORKDESK_DATA_DIR") == "" {
		c.DataDir = "./data"
	}

	c.SecureCookies = c.Env != "dev"
	if v := os.Getenv("WORKDESK_SECURE_COOKIES"); v != "" {
		b, err := strconv.ParseBool(v)
		if err != nil {
			errs = append(errs, fmt.Errorf("WORKDESK_SECURE_COOKIES: %w", err))
		}
		c.SecureCookies = b
	}

	c.WebhooksPrivate = c.Env == "dev"
	if v := os.Getenv("WORKDESK_WEBHOOKS_PRIVATE"); v != "" {
		b, err := strconv.ParseBool(v)
		if err != nil {
			errs = append(errs, fmt.Errorf("WORKDESK_WEBHOOKS_PRIVATE: %w", err))
		}
		c.WebhooksPrivate = b
	}

	var err error
	if c.TrustedProxies, err = prefixes(get("WORKDESK_TRUSTED_PROXIES", "127.0.0.1/32,::1/128")); err != nil {
		errs = append(errs, fmt.Errorf("WORKDESK_TRUSTED_PROXIES: %w", err))
	}
	if c.AllowedIPs, err = prefixes(os.Getenv("WORKDESK_ALLOWED_IPS")); err != nil {
		errs = append(errs, fmt.Errorf("WORKDESK_ALLOWED_IPS: %w", err))
	}

	if err := errors.Join(errs...); err != nil {
		return nil, err
	}
	return c, nil
}

func (c *Config) IsDev() bool { return c.Env == "dev" }

func get(key, def string) string {
	if v := os.Getenv(key); v != "" {
		return v
	}
	return def
}

func prefixes(csv string) ([]netip.Prefix, error) {
	var out []netip.Prefix
	for _, part := range strings.Split(csv, ",") {
		part = strings.TrimSpace(part)
		if part == "" {
			continue
		}
		if !strings.Contains(part, "/") {
			a, err := netip.ParseAddr(part)
			if err != nil {
				return nil, err
			}
			out = append(out, netip.PrefixFrom(a, a.BitLen()))
			continue
		}
		p, err := netip.ParsePrefix(part)
		if err != nil {
			return nil, err
		}
		out = append(out, p.Masked())
	}
	return out, nil
}
