// Command workdesk is the single binary: web server, migrations and admin tasks.
package main

import (
	"bufio"
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"os"
	"os/signal"
	"path/filepath"
	"strconv"
	"strings"
	"syscall"
	"time"
	_ "time/tzdata" // time zones work on hosts without system zone files

	"golang.org/x/term"

	"github.com/SHIVAM-SHARMA-766/workdesk/internal/boards"
	"github.com/SHIVAM-SHARMA-766/workdesk/internal/canvas"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/SHIVAM-SHARMA-766/workdesk/internal/core/activity"
	"github.com/SHIVAM-SHARMA-766/workdesk/internal/core/auth"
	"github.com/SHIVAM-SHARMA-766/workdesk/internal/core/entity"
	"github.com/SHIVAM-SHARMA-766/workdesk/internal/core/export"
	"github.com/SHIVAM-SHARMA-766/workdesk/internal/core/files"
	"github.com/SHIVAM-SHARMA-766/workdesk/internal/core/links"
	"github.com/SHIVAM-SHARMA-766/workdesk/internal/core/notify"
	"github.com/SHIVAM-SHARMA-766/workdesk/internal/core/search"
	"github.com/SHIVAM-SHARMA-766/workdesk/internal/core/settings"
	"github.com/SHIVAM-SHARMA-766/workdesk/internal/core/testdata"
	"github.com/SHIVAM-SHARMA-766/workdesk/internal/core/timetrack"
	"github.com/SHIVAM-SHARMA-766/workdesk/internal/core/webhooks"
	"github.com/SHIVAM-SHARMA-766/workdesk/internal/crm"
	"github.com/SHIVAM-SHARMA-766/workdesk/internal/helpdesk"
	"github.com/SHIVAM-SHARMA-766/workdesk/internal/kb"
	"github.com/SHIVAM-SHARMA-766/workdesk/internal/platform/config"
	"github.com/SHIVAM-SHARMA-766/workdesk/internal/platform/db"
	"github.com/SHIVAM-SHARMA-766/workdesk/internal/platform/secret"
	"github.com/SHIVAM-SHARMA-766/workdesk/internal/server"
	"github.com/SHIVAM-SHARMA-766/workdesk/web"
)

const usage = `workdesk — ticket and task management

Usage:
  workdesk serve                     run migrations, then the web server
  workdesk migrate                   apply database migrations and exit
  workdesk user create  -email E     create the owner account (prompts for password)
  workdesk user reset   -email E     reset password and wipe 2FA (break-glass)
  workdesk user invite  -email E -name N [-role agent] [-modules boards,kb] [-boards 3,4]
                                     invite someone without email; prints the one-time link
  workdesk ip-access off             turn off Settings → IP restrictions (break-glass, when
                                     nobody can get in from their network any more)
  workdesk board create -key K -name N   create a board (prints its id)
  workdesk mailbox add  -email E [-name N] [-days 14]   connect a Gmail account
                                     (app password from WORKDESK_MAILBOX_PASSWORD or prompt)
  workdesk mailbox list | test -id N | sync -id N | backfill -id N
  workdesk rules apply -f triage.json  create/update ticket groups and routing rules from a file
  workdesk rules run [-ungrouped]     re-run every rule on existing tickets
  workdesk cleanup-test-data [-apply] list what automated tests left behind
                                     ("E2E " names, @example.invalid people); -apply deletes it
  workdesk version

Configuration comes from WORKDESK_* environment variables (see deploy/workdesk.env.example).
`

func main() {
	if len(os.Args) < 2 {
		fmt.Fprint(os.Stderr, usage)
		os.Exit(2)
	}
	if os.Args[1] == "version" {
		fmt.Println(server.Version)
		return
	}
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()

	cfg, err := config.Load()
	if err != nil {
		fmt.Fprintln(os.Stderr, "config error:\n"+err.Error())
		os.Exit(1)
	}
	setupLogging(cfg)

	if err := run(ctx, cfg, os.Args[1:]); err != nil {
		slog.Error("fatal", "err", err)
		os.Exit(1)
	}
}

func setupLogging(cfg *config.Config) {
	var lvl slog.Level
	_ = lvl.UnmarshalText([]byte(cfg.LogLevel))
	opts := &slog.HandlerOptions{Level: lvl}
	var h slog.Handler = slog.NewJSONHandler(os.Stdout, opts)
	if cfg.IsDev() {
		h = slog.NewTextHandler(os.Stdout, opts)
	}
	slog.SetDefault(slog.New(h))
}

func run(ctx context.Context, cfg *config.Config, args []string) error {
	pool, err := db.Open(ctx, cfg.DatabaseURL)
	if err != nil {
		return err
	}
	defer pool.Close()

	box, err := secret.New(cfg.MasterKey)
	if err != nil {
		return err
	}
	authSvc := &auth.Service{DB: pool, Box: box, SessionTTL: cfg.SessionTTL, IdleTTL: cfg.SessionIdleTTL,
		OffModules: (&settings.Store{DB: pool}).OffModules}

	switch args[0] {
	case "migrate":
		if err := db.Migrate(ctx, pool); err != nil {
			return fmt.Errorf("migrate: %w", err)
		}
		slog.Info("migrations applied")
		return nil

	case "cleanup-test-data":
		fs := flag.NewFlagSet("cleanup-test-data", flag.ContinueOnError)
		apply := fs.Bool("apply", false, "delete what is listed (default: only list it)")
		if err := fs.Parse(args[1:]); err != nil {
			return err
		}
		if err := db.Migrate(ctx, pool); err != nil {
			return fmt.Errorf("migrate: %w", err)
		}
		return cleanupTestData(ctx, pool, *apply, os.Stdout)

	case "user":
		if len(args) < 2 {
			return errors.New("usage: workdesk user create|reset -email E")
		}
		fs := flag.NewFlagSet("user", flag.ContinueOnError)
		email := fs.String("email", "", "owner email")
		name := fs.String("name", "", "display name (invite)")
		role := fs.String("role", "agent", "admin | agent | viewer (invite)")
		modules := fs.String("modules", "tickets", "comma-separated modules (invite)")
		boardIDs := fs.String("boards", "", "limit Boards to these board ids (invite)")
		if err := fs.Parse(args[2:]); err != nil {
			return err
		}
		if *email == "" {
			return errors.New("-email is required")
		}
		if err := db.Migrate(ctx, pool); err != nil {
			return err
		}
		if args[1] == "invite" {
			return inviteCmd(ctx, cfg, authSvc, *email, *name, *role, *modules, *boardIDs)
		}
		pw, err := readPassword()
		if err != nil {
			return err
		}
		switch args[1] {
		case "create":
			id, err := authSvc.CreateOwner(ctx, *email, pw)
			if err != nil {
				return err
			}
			fmt.Printf("owner created (id %d). Sign in and set up 2FA.\n", id)
		case "reset":
			if err := authSvc.ResetPassword(ctx, *email, pw); err != nil {
				return err
			}
			fmt.Println("password reset, 2FA removed, all sessions revoked. Sign in and set up 2FA again.")
		default:
			return fmt.Errorf("unknown user command %q", args[1])
		}
		return nil

	case "ip-access":
		if len(args) != 2 || args[1] != "off" {
			return errors.New("usage: workdesk ip-access off")
		}
		if err := db.Migrate(ctx, pool); err != nil {
			return err
		}
		was, err := authSvc.OpenIPAccess(ctx)
		if err != nil {
			return err
		}
		if was {
			fmt.Println("IP restrictions are off: people can sign in from any network. The list is kept.")
		} else {
			fmt.Println("IP restrictions were not on. If the server still says \"forbidden\", check WORKDESK_ALLOWED_IPS.")
		}
		return nil

	case "board":
		if len(args) < 2 || args[1] != "create" {
			return errors.New("usage: workdesk board create -key K -name N")
		}
		fs := flag.NewFlagSet("board", flag.ContinueOnError)
		key := fs.String("key", "", "board key, e.g. WD")
		name := fs.String("name", "", "board name")
		if err := fs.Parse(args[2:]); err != nil {
			return err
		}
		if err := db.Migrate(ctx, pool); err != nil {
			return err
		}
		p, err := (&boards.Service{DB: pool}).CreateProject(ctx, boards.ProjectInput{Key: *key, Name: *name})
		if err != nil {
			return err
		}
		fmt.Printf("board %s created (id %d)\n", p.Key, p.ID)
		return nil

	case "mailbox":
		if err := db.Migrate(ctx, pool); err != nil {
			return err
		}
		hd := &helpdesk.Service{DB: pool, Box: box, Files: &files.Store{Dir: filepath.Join(cfg.DataDir, "files")}}
		return mailboxCmd(ctx, hd, args[1:])

	case "rules":
		if err := db.Migrate(ctx, pool); err != nil {
			return err
		}
		hd := &helpdesk.Service{DB: pool, Box: box, Files: &files.Store{Dir: filepath.Join(cfg.DataDir, "files")}}
		return rulesCmd(ctx, hd, args[1:])

	case "serve":
		if err := db.Migrate(ctx, pool); err != nil {
			return fmt.Errorf("migrate: %w", err)
		}
		hd := &helpdesk.Service{DB: pool, Box: box, Files: &files.Store{Dir: filepath.Join(cfg.DataDir, "files")},
			ProxyKey: deriveKey(cfg.MasterKey, "image-proxy"), Settings: &settings.Store{DB: pool}, PublicURL: cfg.PublicURL}
		runner := helpdesk.NewRunner(hd, time.Minute)
		go runner.Run(ctx)
		// Email copies of notifications, from the primary mailbox.
		go (&notify.Emailer{DB: pool, Mail: hd, PublicURL: cfg.PublicURL, OrgName: (&settings.Store{DB: pool}).OrgName}).Run(ctx)
		bd := &boards.Service{DB: pool, Tickets: hd, Files: hd.Files}
		kbs := &kb.Service{DB: pool, Tickets: hd, IssueIDByKey: bd.IssueIDByKey, PublicURL: cfg.PublicURL, Files: hd.Files,
			Loc: (&settings.Store{DB: pool}).Location, Site: func(ctx context.Context) kb.Site {
				st, err := (&settings.Store{DB: pool}).Get(ctx)
				return kb.Site{On: err == nil && st.HelpCentreEnabled, Name: st.OrgName, Logo: st.Logo}
			}}
		cv := &canvas.Service{DB: pool, Files: hd.Files}
		cr := &crm.Service{DB: pool, Files: hd.Files, Mail: hd, Due: bd, PublicURL: cfg.PublicURL}
		hd.OnNewTicket = func(ctx context.Context, id int64) {
			if _, _, err := cr.FromTicket(ctx, id); err != nil {
				slog.Warn("requester to contact", "ticket", id, "err", err)
			}
		}
		ents := entity.Registry{"ticket": hd.ResolveTicket, "issue": bd.ResolveIssue, "page": kbs.ResolvePage, "drawing": cv.ResolveDrawing,
			"contact": cr.ResolveContact, "company": cr.ResolveCompany}
		exp := &export.Service{DB: pool, Files: hd.Files, Dir: filepath.Join(cfg.DataDir, "exports"), Version: server.Version}
		go exp.Run(ctx)
		wh := &webhooks.Service{DB: pool, Box: box, PublicURL: cfg.PublicURL, AllowPrivate: cfg.WebhooksPrivate,
			Describe: map[string]webhooks.Describer{"ticket": helpdesk.WebhookTicket, "contact": crm.WebhookContact, "company": crm.WebhookCompany}}
		activity.OnRecord(wh.Queue)
		go wh.Run(ctx)
		return serve(ctx, cfg, server.Deps{Cfg: cfg, DB: pool, Auth: authSvc, Helpdesk: hd, Runner: runner, Export: exp, Webhooks: wh,
			Boards: bd, Time: &timetrack.Service{DB: pool, Entities: ents, Loc: (&settings.Store{DB: pool}).Location}, Links: &links.Service{DB: pool, Entities: ents},
			KB: kbs, Canvas: cv, CRM: cr,
			Search: map[string]search.Searcher{"ticket": hd.Search, "issue": bd.Search, "page": kbs.Search, "drawing": cv.Search, "crm": cr.Search},
			Web:    web.FS()})

	default:
		return fmt.Errorf("unknown command %q\n\n%s", args[0], usage)
	}
}

func serve(ctx context.Context, cfg *config.Config, d server.Deps) error {
	if d.Web == nil {
		slog.Warn("no built SPA embedded; serving API only (run `make web` first)")
	}
	srv := &http.Server{
		Addr:              cfg.Addr,
		Handler:           server.New(d),
		ReadHeaderTimeout: 10 * time.Second,
		ReadTimeout:       60 * time.Second,
		WriteTimeout:      60 * time.Second,
		IdleTimeout:       120 * time.Second,
		MaxHeaderBytes:    64 << 10,
	}

	go func() {
		t := time.NewTicker(time.Hour)
		defer t.Stop()
		for {
			select {
			case <-ctx.Done():
				return
			case <-t.C:
				if n, err := d.Auth.PurgeExpired(ctx); err != nil {
					slog.Warn("session purge failed", "err", err)
				} else if n > 0 {
					slog.Info("expired sessions purged", "count", n)
				}
			}
		}
	}()

	errc := make(chan error, 1)
	go func() {
		slog.Info("listening", "addr", cfg.Addr, "version", server.Version, "env", cfg.Env)
		errc <- srv.ListenAndServe()
	}()
	select {
	case err := <-errc:
		return err
	case <-ctx.Done():
	}
	slog.Info("shutting down")
	sctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer cancel()
	return srv.Shutdown(sctx)
}

func readPassword() (string, error) {
	if pw := os.Getenv("WORKDESK_OWNER_PASSWORD"); pw != "" {
		return pw, nil
	}
	if !term.IsTerminal(int(os.Stdin.Fd())) {
		line, err := bufio.NewReader(os.Stdin).ReadString('\n')
		return strings.TrimRight(line, "\r\n"), err
	}
	fmt.Fprint(os.Stderr, "Password (min 12 chars): ")
	a, err := term.ReadPassword(int(os.Stdin.Fd()))
	fmt.Fprintln(os.Stderr)
	if err != nil {
		return "", err
	}
	fmt.Fprint(os.Stderr, "Repeat: ")
	b, err := term.ReadPassword(int(os.Stdin.Fd()))
	fmt.Fprintln(os.Stderr)
	if err != nil {
		return "", err
	}
	if string(a) != string(b) {
		return "", errors.New("passwords do not match")
	}
	return string(a), nil
}

// deriveKey makes a purpose-specific key so the master key is never reused directly.
func deriveKey(master []byte, purpose string) []byte {
	m := hmac.New(sha256.New, master)
	m.Write([]byte("workdesk/" + purpose))
	return m.Sum(nil)
}

func mailboxCmd(ctx context.Context, hd *helpdesk.Service, args []string) error {
	if len(args) == 0 {
		return errors.New("usage: workdesk mailbox add|list|test|sync|backfill")
	}
	fs := flag.NewFlagSet("mailbox", flag.ContinueOnError)
	email := fs.String("email", "", "Gmail address")
	name := fs.String("name", "", "display name used in From")
	days := fs.Int("days", 14, "history to import on first sync")
	id := fs.Int64("id", 0, "mailbox id")
	if err := fs.Parse(args[1:]); err != nil {
		return err
	}
	switch args[0] {
	case "add":
		if *email == "" {
			return errors.New("-email is required")
		}
		pw := os.Getenv("WORKDESK_MAILBOX_PASSWORD")
		if pw == "" && !term.IsTerminal(int(os.Stdin.Fd())) {
			line, err := bufio.NewReader(os.Stdin).ReadString('\n')
			if err != nil && line == "" {
				return fmt.Errorf("read app password from stdin: %w", err)
			}
			pw = strings.TrimRight(line, "\r\n")
		}
		if pw == "" {
			fmt.Fprint(os.Stderr, "App password: ")
			b, err := term.ReadPassword(int(os.Stdin.Fd()))
			fmt.Fprintln(os.Stderr)
			if err != nil {
				return err
			}
			pw = string(b)
		}
		// Same palette as the web form, so mailboxes are told apart at a glance.
		palette := []string{"#6366f1", "#0ea5e9", "#10b981", "#f59e0b", "#ef4444", "#8b5cf6"}
		existing, _ := hd.Mailboxes(ctx)
		m, err := hd.CreateMailbox(ctx, helpdesk.MailboxInput{Email: *email, DisplayName: *name, Password: &pw, ImportDays: *days,
			Color: palette[len(existing)%len(palette)]})
		if err != nil {
			return err
		}
		fmt.Printf("mailbox %d added: %s\n", m.ID, m.Email)
		return nil
	case "list":
		mbs, err := hd.Mailboxes(ctx)
		if err != nil {
			return err
		}
		for _, m := range mbs {
			last := "never"
			if m.LastSyncAt != nil {
				last = m.LastSyncAt.Format(time.RFC3339)
			}
			fmt.Printf("%d\t%s\tenabled=%v\tlast_sync=%s\tsent=%q\terror=%q\n", m.ID, m.Email, m.Enabled, last, m.SentFolder, m.LastError)
		}
		return nil
	case "backfill":
		m, err := hd.Mailbox(ctx, *id)
		if err != nil {
			return fmt.Errorf("mailbox %d: %w", *id, err)
		}
		cats, unsub, err := hd.Backfill(ctx, m)
		fmt.Printf("gmail tabs set on %d messages; unsubscribe info on %d messages\n", cats, unsub)
		return err
	case "test", "sync":
		m, err := hd.Mailbox(ctx, *id)
		if err != nil {
			return fmt.Errorf("mailbox %d: %w", *id, err)
		}
		if args[0] == "test" {
			n, err := hd.TestConnection(ctx, m)
			if err != nil {
				return err
			}
			fmt.Printf("ok: %s has %d messages in INBOX\n", m.Email, n)
			return nil
		}
		n, err := hd.SyncMailbox(ctx, m)
		fmt.Printf("imported %d messages\n", n)
		return err
	}
	return fmt.Errorf("unknown mailbox command %q", args[0])
}

// rulesCmd: apply a groups+rules file, and re-run rules on existing tickets.
//
//	workdesk rules apply -f triage.json
//	workdesk rules run [-ungrouped]
func rulesCmd(ctx context.Context, hd *helpdesk.Service, args []string) error {
	if len(args) == 0 {
		return errors.New("usage: workdesk rules apply -f file.json | run [-ungrouped]")
	}
	fs := flag.NewFlagSet("rules", flag.ContinueOnError)
	file := fs.String("f", "", "triage JSON file (- for stdin)")
	ungrouped := fs.Bool("ungrouped", false, "only tickets without a group")
	if err := fs.Parse(args[1:]); err != nil {
		return err
	}
	switch args[0] {
	case "apply":
		var r io.Reader = os.Stdin
		if *file != "" && *file != "-" {
			f, err := os.Open(*file)
			if err != nil {
				return err
			}
			defer f.Close()
			r = f
		}
		var cfg helpdesk.TriageConfig
		dec := json.NewDecoder(r)
		dec.DisallowUnknownFields()
		if err := dec.Decode(&cfg); err != nil {
			return fmt.Errorf("read triage file: %w", err)
		}
		g, n, err := hd.ApplyTriage(ctx, cfg)
		if err != nil {
			return err
		}
		fmt.Printf("applied %d groups and %d rules\n", g, n)
		return nil
	case "run":
		n, err := hd.RunAllRulesOnExisting(ctx, *ungrouped)
		if err != nil {
			return err
		}
		fmt.Printf("rules matched %d tickets\n", n)
		return nil
	}
	return fmt.Errorf("unknown rules command %q", args[0])
}

// inviteCmd invites someone from the server, on behalf of the owner, without
// sending email: the one-time link is printed for whoever runs the command.
func inviteCmd(ctx context.Context, cfg *config.Config, svc *auth.Service, email, name, role, modules, boardIDs string) error {
	var ownerID int64
	if err := svc.DB.QueryRow(ctx, `SELECT id FROM users WHERE role='owner'`).Scan(&ownerID); err != nil {
		return fmt.Errorf("no owner yet: create one first (%w)", err)
	}
	in := auth.AgentInput{Email: email, Name: name, Role: role, Modules: strings.Split(modules, ","), Scopes: map[string][]int64{}}
	off := false
	in.NotifyEmail = &off
	if boardIDs != "" {
		for _, v := range strings.Split(boardIDs, ",") {
			id, err := strconv.ParseInt(strings.TrimSpace(v), 10, 64)
			if err != nil {
				return fmt.Errorf("bad board id %q", v)
			}
			in.Scopes["boards"] = append(in.Scopes["boards"], id)
		}
	}
	by := &auth.Session{UserID: ownerID, User: auth.User{ID: ownerID, Role: auth.RoleOwner}}
	a, tok, err := svc.InviteAgent(ctx, by, in)
	if err != nil {
		return err
	}
	fmt.Printf("invited %s (id %d). One-time link, valid 7 days:\n%s/invite#%s\n", a.Email, a.ID, cfg.PublicURL, tok)
	return nil
}

// cleanupTestData lists test data, or removes it with apply, all at once.
func cleanupTestData(ctx context.Context, pool *pgxpool.Pool, apply bool, w io.Writer) error {
	find := testdata.Find
	if apply {
		find = testdata.Remove
	}
	groups, err := find(ctx, pool)
	if err != nil {
		return err
	}
	kept, err := testdata.Kept(ctx, pool)
	if err != nil {
		return err
	}
	for _, g := range kept {
		fmt.Fprintf(w, "Kept %d %s: %s\n", len(g.Items), g.Kind, g.Why)
	}
	if len(groups) == 0 {
		fmt.Fprintln(w, "No test data to remove.")
		return nil
	}
	verb := "Found"
	if apply {
		verb = "Removed"
	}
	total := 0
	for _, g := range groups {
		total += len(g.Items)
		fmt.Fprintf(w, "%s %d %s\n", verb, len(g.Items), g.Kind)
		for i, it := range g.Items {
			if i == 8 {
				fmt.Fprintf(w, "    … and %d more\n", len(g.Items)-i)
				break
			}
			fmt.Fprintf(w, "    %s\n", it.Label)
		}
	}
	if !apply {
		fmt.Fprintf(w, "\n%d items. Nothing was changed; run again with -apply to delete them (back up first).\n", total)
	}
	return nil
}
