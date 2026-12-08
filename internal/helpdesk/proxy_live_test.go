package helpdesk

import (
	"net/http/httptest"
	"net/url"
	"os"
	"testing"
)

// Opt-in: WORKDESK_LIVE_NET=1 go test -run TestProxyLive ./internal/helpdesk
func TestProxyLive(t *testing.T) {
	if os.Getenv("WORKDESK_LIVE_NET") == "" {
		t.Skip("set WORKDESK_LIVE_NET=1 to fetch real images")
	}
	svc := &Service{ProxyKey: []byte("k")}
	h := &Handler{Svc: svc}
	for _, u := range []string{
		"https://www.gstatic.com/images/branding/googlelogo/2x/googlelogo_color_74x24dp.png",
		"https://services.google.com/fh/files/emails/google_logo_orig.png",
	} {
		rec := httptest.NewRecorder()
		h.imageProxy(rec, httptest.NewRequest("GET", "/api/image-proxy?u="+url.QueryEscape(u)+"&s="+svc.signURL(u), nil))
		t.Logf("%d %s %d bytes %s", rec.Code, rec.Header().Get("Content-Type"), rec.Body.Len(), u)
		if rec.Code != 200 {
			t.Errorf("proxy failed for %s: %s", u, rec.Body)
		}
	}
}
