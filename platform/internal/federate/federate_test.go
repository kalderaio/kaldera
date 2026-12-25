package federate

import (
	"context"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/tls"
	"crypto/x509"
	"crypto/x509/pkix"
	"io"
	"math/big"
	"net"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"sync"
	"testing"
	"time"

	"github.com/openkaldera/kaldera/platform/internal/seedlink"
	"github.com/openkaldera/kaldera/shared/mseed3"
)

var t0 = time.Date(2026, 11, 20, 0, 0, 0, 0, time.UTC)

func rec(t *testing.T, sid string, sec int) []byte {
	t.Helper()
	s := make([]int32, 100)
	for i := range s {
		s[i] = int32(i + sec*7)
	}
	b, err := mseed3.Encode(&mseed3.Record{SID: sid, Start: t0.Add(time.Duration(sec) * time.Second), SampleRate: 100, Samples: s})
	if err != nil {
		t.Fatal(err)
	}
	return b
}

// selfSigned returns a server TLS config and a client config that trusts it.
func selfSigned(t *testing.T) (*tls.Config, *tls.Config) {
	t.Helper()
	key, _ := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	tmpl := &x509.Certificate{SerialNumber: big.NewInt(1), Subject: pkix.Name{CommonName: "seedlink.id-obs1"},
		DNSNames: []string{"seedlink.id-obs1"}, IPAddresses: []net.IP{net.ParseIP("127.0.0.1")},
		NotBefore: time.Now().Add(-time.Hour), NotAfter: time.Now().Add(time.Hour), KeyUsage: x509.KeyUsageDigitalSignature,
		ExtKeyUsage: []x509.ExtKeyUsage{x509.ExtKeyUsageServerAuth}}
	der, _ := x509.CreateCertificate(rand.Reader, tmpl, tmpl, &key.PublicKey, key)
	cert, _ := x509.ParseCertificate(der)
	pool := x509.NewCertPool()
	pool.AddCert(cert)
	return &tls.Config{Certificates: []tls.Certificate{{Certificate: [][]byte{der}, PrivateKey: key}}},
		&tls.Config{RootCAs: pool, ServerName: "seedlink.id-obs1"}
}

type fakeIngest struct {
	mu   sync.Mutex
	seen map[string]int // SID|start -> deliveries
}

func (f *fakeIngest) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	if r.Header.Get("X-Producer-Id") != "federation-id-obs1" {
		http.Error(w, "producer", http.StatusForbidden)
		return
	}
	body, _ := io.ReadAll(r.Body)
	recs, err := mseed3.Split(body)
	if err != nil {
		http.Error(w, err.Error(), http.StatusBadRequest)
		return
	}
	f.mu.Lock()
	for _, b := range recs {
		h, _ := mseed3.ParseHeader(b)
		f.seen[h.SID+"|"+h.Start.Format(time.RFC3339)]++
	}
	f.mu.Unlock()
	w.Write([]byte(`{"accepted":1}`))
}

func (f *fakeIngest) count() (distinct, total int) {
	f.mu.Lock()
	defer f.mu.Unlock()
	for _, n := range f.seen {
		distinct++
		total += n
	}
	return
}

func TestPullResumeOverTLS(t *testing.T) {
	ring := seedlink.NewRing(10000)
	for sec := 0; sec < 10; sec++ {
		ring.AddRecord(rec(t, "FDSN:XX_ST01_00_H_H_Z", sec))
		ring.AddRecord(rec(t, "FDSN:XX_ST02_00_H_H_Z", sec))
		ring.AddRecord(rec(t, "FDSN:YY_OTHER_00_H_H_Z", sec)) // another network, not requested
	}
	srvTLS, cliTLS := selfSigned(t)
	ln, err := tls.Listen("tcp", "127.0.0.1:0", srvTLS)
	if err != nil {
		t.Fatal(err)
	}
	sctx, scancel := context.WithCancel(context.Background())
	defer scancel()
	go (&seedlink.Server{Ring: ring, Software: "test", Organization: "id-obs1"}).Serve(sctx, ln)

	ing := &fakeIngest{seen: map[string]int{}}
	hs := httptest.NewServer(ing)
	defer hs.Close()
	cfg := Config{Region: "id-obs1", Addr: ln.Addr().String(), TLS: cliTLS, Stations: []string{"XX_*"},
		Selects: []string{"*_H_H_Z"}, FromAll: true, IngestURL: hs.URL, Token: "t",
		StateFile: filepath.Join(t.TempDir(), "state.json"), Flush: 50 * time.Millisecond}

	run := func(want int) {
		p, err := New(cfg)
		if err != nil {
			t.Fatal(err)
		}
		ctx, cancel := context.WithCancel(context.Background())
		done := make(chan struct{})
		go func() { p.Run(ctx); close(done) }()
		deadline := time.Now().Add(10 * time.Second)
		for time.Now().Before(deadline) {
			if d, _ := ing.count(); d >= want {
				break
			}
			time.Sleep(20 * time.Millisecond)
		}
		time.Sleep(200 * time.Millisecond) // let the last batch's state save
		cancel()
		<-done
	}

	run(20)
	if d, tot := ing.count(); d != 20 || tot != 20 {
		t.Fatalf("first session: %d distinct, %d deliveries; want 20 and 20 (only network XX)", d, tot)
	}
	for sec := 10; sec < 15; sec++ {
		ring.AddRecord(rec(t, "FDSN:XX_ST01_00_H_H_Z", sec))
		ring.AddRecord(rec(t, "FDSN:XX_ST02_00_H_H_Z", sec))
	}
	run(30)
	if d, tot := ing.count(); d != 30 || tot != 30 {
		t.Fatalf("after resume: %d distinct, %d deliveries; want 30 and 30 (no gap, nothing repeated)", d, tot)
	}
}
