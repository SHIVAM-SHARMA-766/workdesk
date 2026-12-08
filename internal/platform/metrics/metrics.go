// Package metrics exposes a minimal Prometheus text endpoint without the
// client library (keeps the binary and RSS small on the 1 GB host).
package metrics

import (
	"fmt"
	"net/http"
	"runtime"
	"sort"
	"strconv"
	"sync"
	"time"
)

type reqKey struct {
	route  string
	status int
}

type reqVal struct {
	count uint64
	sum   float64
}

var (
	mu       sync.Mutex
	requests = map[reqKey]*reqVal{}
	gauges   = map[string]func() float64{}
	started  = time.Now()
)

func ObserveRequest(route string, status int, d time.Duration) {
	mu.Lock()
	defer mu.Unlock()
	k := reqKey{route, status}
	v := requests[k]
	if v == nil {
		v = &reqVal{}
		requests[k] = v
	}
	v.count++
	v.sum += d.Seconds()
}

// RegisterGauge adds a named gauge evaluated at scrape time.
func RegisterGauge(name string, f func() float64) {
	mu.Lock()
	defer mu.Unlock()
	gauges[name] = f
}

func Handler() http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Type", "text/plain; version=0.0.4")
		var ms runtime.MemStats
		runtime.ReadMemStats(&ms)
		fmt.Fprintf(w, "workdesk_uptime_seconds %f\n", time.Since(started).Seconds())
		fmt.Fprintf(w, "go_goroutines %d\n", runtime.NumGoroutine())
		fmt.Fprintf(w, "go_memstats_heap_inuse_bytes %d\n", ms.HeapInuse)
		fmt.Fprintf(w, "go_memstats_sys_bytes %d\n", ms.Sys)

		mu.Lock()
		defer mu.Unlock()
		keys := make([]reqKey, 0, len(requests))
		for k := range requests {
			keys = append(keys, k)
		}
		sort.Slice(keys, func(i, j int) bool {
			if keys[i].route != keys[j].route {
				return keys[i].route < keys[j].route
			}
			return keys[i].status < keys[j].status
		})
		fmt.Fprintln(w, "# TYPE workdesk_http_requests_total counter")
		for _, k := range keys {
			fmt.Fprintf(w, "workdesk_http_requests_total{route=%s,status=\"%d\"} %d\n", strconv.Quote(k.route), k.status, requests[k].count)
		}
		fmt.Fprintln(w, "# TYPE workdesk_http_request_seconds_sum counter")
		for _, k := range keys {
			fmt.Fprintf(w, "workdesk_http_request_seconds_sum{route=%s,status=\"%d\"} %f\n", strconv.Quote(k.route), k.status, requests[k].sum)
		}
		names := make([]string, 0, len(gauges))
		for n := range gauges {
			names = append(names, n)
		}
		sort.Strings(names)
		for _, n := range names {
			fmt.Fprintf(w, "%s %f\n", n, gauges[n]())
		}
	})
}
