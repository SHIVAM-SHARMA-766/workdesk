package helpdesk

import (
	"context"
	"strings"
	"testing"

	"github.com/SHIVAM-SHARMA-766/workdesk/internal/platform/testdb"
)

func TestTemplateFolders(t *testing.T) {
	ctx := context.Background()
	pool := testdb.New(t, "helpdesk_template_folders")
	svc := &Service{DB: pool}
	mk := func(name, folder string) *Template {
		t.Helper()
		tp, err := svc.SaveTemplate(ctx, 0, templateInput{Name: name, Body: "Hi", Folder: folder})
		if err != nil {
			t.Fatal(err)
		}
		return tp
	}
	refund := mk("Refund issued", "  Billing   team ")
	if refund.Folder != "Billing team" {
		t.Fatalf("folder not tidied: %q", refund.Folder)
	}
	// A new casing joins the existing folder.
	if inv := mk("Invoice copy", "billing TEAM"); inv.Folder != "Billing team" {
		t.Fatalf("case variant made a new folder: %q", inv.Folder)
	}
	mk("Where is my parcel", "Shipping")
	mk("Thanks", "")
	if _, err := svc.SaveTemplate(ctx, 0, templateInput{Name: "Long", Body: "x", Folder: strings.Repeat("f", 61)}); err == nil {
		t.Fatal("accepted a 61-character folder")
	}
	if _, err := svc.SaveTemplate(ctx, 0, templateInput{Name: "refund ISSUED", Body: "x"}); err == nil || !strings.Contains(err.Error(), "exists") {
		t.Fatalf("duplicate name: %v", err)
	}

	order := func() string {
		list, err := svc.Templates(ctx)
		if err != nil {
			t.Fatal(err)
		}
		var b []string
		for _, x := range list {
			b = append(b, x.Folder+"/"+x.Name)
		}
		return strings.Join(b, ", ")
	}
	if got := order(); got != "Billing team/Invoice copy, Billing team/Refund issued, Shipping/Where is my parcel, /Thanks" {
		t.Fatalf("order: %s", got)
	}

	// Rename, merge into another folder, take out of folders.
	if n, err := svc.RenameTemplateFolder(ctx, "billing team", "Payments"); err != nil || n != 2 {
		t.Fatalf("rename: %d %v", n, err)
	}
	if n, _ := svc.RenameTemplateFolder(ctx, "Payments", "payments"); n != 2 {
		t.Fatalf("case-only rename moved %d", n)
	}
	if n, _ := svc.RenameTemplateFolder(ctx, "shipping", "PAYMENTS"); n != 1 {
		t.Fatalf("merge moved %d", n)
	}
	if got := order(); got != "payments/Invoice copy, payments/Refund issued, payments/Where is my parcel, /Thanks" {
		t.Fatalf("after merge: %s", got)
	}
	if n, _ := svc.RenameTemplateFolder(ctx, "payments", ""); n != 3 {
		t.Fatalf("remove folder moved %d", n)
	}
	if _, err := svc.RenameTemplateFolder(ctx, "", "x"); err == nil {
		t.Fatal("renamed the no-folder group")
	}
	var moved int
	pool.QueryRow(ctx, `SELECT count(*) FROM activity WHERE entity_type='reply_template' AND action='moved'`).Scan(&moved)
	if moved != 2+2+1+3 {
		t.Fatalf("moved history rows %d", moved)
	}

	// Editing keeps or changes the folder.
	up, err := svc.SaveTemplate(ctx, refund.ID, templateInput{Name: "Refund issued", Body: "Hello", Folder: "Billing"})
	if err != nil || up.Folder != "Billing" || up.Body != "Hello" {
		t.Fatalf("edit: %+v %v", up, err)
	}
}
