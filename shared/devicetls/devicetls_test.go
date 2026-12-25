package devicetls

import (
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/tls"
	"crypto/x509"
	"crypto/x509/pkix"
	"encoding/pem"
	"io"
	"math/big"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"testing"
	"time"
)

type ca struct {
	cert *x509.Certificate
	key  *ecdsa.PrivateKey
	pem  []byte
}

func newCA(t *testing.T, name string) ca {
	t.Helper()
	key, _ := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	tmpl := &x509.Certificate{SerialNumber: big.NewInt(1), Subject: pkix.Name{CommonName: name}, IsCA: true,
		BasicConstraintsValid: true, KeyUsage: x509.KeyUsageCertSign, NotBefore: time.Now().Add(-time.Hour), NotAfter: time.Now().Add(time.Hour)}
	der, err := x509.CreateCertificate(rand.Reader, tmpl, tmpl, &key.PublicKey, key)
	if err != nil {
		t.Fatal(err)
	}
	c, _ := x509.ParseCertificate(der)
	return ca{c, key, pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: der})}
}

// issue writes a leaf certificate and key into dir and returns their paths.
func (a ca) issue(t *testing.T, dir, name string, serial int64, server bool, uri string) (string, string) {
	t.Helper()
	key, _ := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	tmpl := &x509.Certificate{SerialNumber: big.NewInt(serial), Subject: pkix.Name{CommonName: name},
		NotBefore: time.Now().Add(-time.Hour), NotAfter: time.Now().Add(time.Hour), KeyUsage: x509.KeyUsageDigitalSignature}
	if server {
		tmpl.ExtKeyUsage = []x509.ExtKeyUsage{x509.ExtKeyUsageServerAuth}
		tmpl.IPAddresses = []net.IP{net.ParseIP("127.0.0.1")}
	} else {
		tmpl.ExtKeyUsage = []x509.ExtKeyUsage{x509.ExtKeyUsageClientAuth}
	}
	if uri != "" {
		tmpl.URIs = append(tmpl.URIs, DeviceURI(uri))
	}
	der, err := x509.CreateCertificate(rand.Reader, tmpl, a.cert, &key.PublicKey, a.key)
	if err != nil {
		t.Fatal(err)
	}
	kb, _ := x509.MarshalECPrivateKey(key)
	cp, kp := filepath.Join(dir, name+".crt"), filepath.Join(dir, name+".key")
	os.WriteFile(cp, pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: der}), 0o600)
	os.WriteFile(kp, pem.EncodeToMemory(&pem.Block{Type: "EC PRIVATE KEY", Bytes: kb}), 0o600)
	return cp, kp
}

func TestMutualTLS(t *testing.T) {
	dir := t.TempDir()
	regionCA, deviceCA, otherCA := newCA(t, "region"), newCA(t, "devices"), newCA(t, "other")
	os.WriteFile(filepath.Join(dir, "region.pem"), regionCA.pem, 0o600)
	os.WriteFile(filepath.Join(dir, "devices.pem"), deviceCA.pem, 0o600)
	scert, skey := regionCA.issue(t, dir, "ingest", 2, true, "")
	scfg, err := ServerConfig(scert, skey, filepath.Join(dir, "devices.pem"))
	if err != nil {
		t.Fatal(err)
	}
	ln, err := tls.Listen("tcp", "127.0.0.1:0", scfg)
	if err != nil {
		t.Fatal(err)
	}
	hs := &http.Server{Handler: http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		id, _ := PeerDevice(r.TLS)
		io.WriteString(w, id)
	})}
	go hs.Serve(ln)
	defer hs.Close()
	srv := struct{ URL string }{"https://" + ln.Addr().String()}

	get := func(cert, key string) (string, error) {
		cfg, err := ClientConfig(cert, key, filepath.Join(dir, "region.pem"))
		if err != nil {
			return "", err
		}
		c := &http.Client{Transport: &http.Transport{TLSClientConfig: cfg}}
		resp, err := c.Get(srv.URL)
		if err != nil {
			return "", err
		}
		defer resp.Body.Close()
		b, _ := io.ReadAll(resp.Body)
		return string(b), nil
	}

	// The SPIFFE URI wins over the Common Name.
	c, k := deviceCA.issue(t, dir, "gw-a", 3, false, "gw-office-a")
	if id, err := get(c, k); err != nil || id != "gw-office-a" {
		t.Fatalf("id %q, err %v", id, err)
	}
	// Renewal: new files are picked up by the next handshake, without a new client config.
	cfg, _ := ClientConfig(c, k, filepath.Join(dir, "region.pem"))
	time.Sleep(10 * time.Millisecond)
	c2, k2 := deviceCA.issue(t, dir, "gw-a", 4, false, "gw-office-a2")
	if c2 != c || k2 != k {
		t.Fatal("paths changed")
	}
	future := time.Now().Add(time.Second)
	os.Chtimes(c, future, future)
	cl := &http.Client{Transport: &http.Transport{TLSClientConfig: cfg}}
	resp, err := cl.Get(srv.URL)
	if err != nil {
		t.Fatal(err)
	}
	b, _ := io.ReadAll(resp.Body)
	resp.Body.Close()
	if string(b) != "gw-office-a2" {
		t.Fatalf("after renewal: %q", b)
	}
	// A certificate from another CA is refused at the handshake.
	oc, ok := otherCA.issue(t, dir, "intruder", 5, false, "gw-office-a")
	if _, err := get(oc, ok); err == nil {
		t.Fatal("certificate from an unknown CA accepted")
	}
	// No client certificate at all is refused.
	roots := x509.NewCertPool()
	roots.AppendCertsFromPEM(regionCA.pem)
	plain := &http.Client{Transport: &http.Transport{TLSClientConfig: &tls.Config{RootCAs: roots}}}
	if _, err := plain.Get(srv.URL); err == nil {
		t.Fatal("connection without a client certificate accepted")
	}
}
