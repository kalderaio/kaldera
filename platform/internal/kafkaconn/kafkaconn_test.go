package kafkaconn

import (
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/x509"
	"crypto/x509/pkix"
	"encoding/pem"
	"math/big"
	"os"
	"path/filepath"
	"testing"
	"time"
)

func writePEM(t *testing.T, path, typ string, der []byte) {
	t.Helper()
	if err := os.WriteFile(path, pem.EncodeToMemory(&pem.Block{Type: typ, Bytes: der}), 0o600); err != nil {
		t.Fatal(err)
	}
}

func TestTLSConfig(t *testing.T) {
	dir := t.TempDir()
	key, _ := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	tmpl := &x509.Certificate{SerialNumber: big.NewInt(1), Subject: pkix.Name{CommonName: "ingest"},
		NotBefore: time.Now().Add(-time.Hour), NotAfter: time.Now().Add(time.Hour), IsCA: true, BasicConstraintsValid: true,
		KeyUsage: x509.KeyUsageCertSign | x509.KeyUsageDigitalSignature, ExtKeyUsage: []x509.ExtKeyUsage{x509.ExtKeyUsageClientAuth}}
	der, err := x509.CreateCertificate(rand.Reader, tmpl, tmpl, &key.PublicKey, key)
	if err != nil {
		t.Fatal(err)
	}
	kder, _ := x509.MarshalECPrivateKey(key)
	ca, crt, k := filepath.Join(dir, "ca.crt"), filepath.Join(dir, "user.crt"), filepath.Join(dir, "user.key")
	writePEM(t, ca, "CERTIFICATE", der)
	writePEM(t, crt, "CERTIFICATE", der)
	writePEM(t, k, "EC PRIVATE KEY", kder)

	t.Setenv("KALDERA_ENV", "")
	if c, err := TLSConfig(); c != nil || err != nil {
		t.Fatalf("no settings must mean plaintext in development: %v %v", c, err)
	}
	t.Setenv("KALDERA_ENV", "production")
	if _, err := TLSConfig(); err == nil {
		t.Fatal("plaintext accepted in production")
	}
	t.Setenv("KAFKA_TLS_CA_FILE", ca)
	if _, err := TLSConfig(); err == nil {
		t.Fatal("a partial TLS configuration was accepted")
	}
	t.Setenv("KAFKA_TLS_CERT_FILE", crt)
	t.Setenv("KAFKA_TLS_KEY_FILE", k)
	c, err := TLSConfig()
	if err != nil || c == nil || len(c.Certificates) != 1 || c.RootCAs == nil {
		t.Fatalf("tls config: %v %v", c, err)
	}
	if d, err := Dialer(); err != nil || d.TLS == nil {
		t.Fatalf("dialer: %v", err)
	}
	if tr, err := Transport(); err != nil || tr.TLS == nil {
		t.Fatalf("transport: %v", err)
	}
}
