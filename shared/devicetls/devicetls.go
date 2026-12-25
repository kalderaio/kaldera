// Package devicetls is mutual TLS between field devices (gateways, station agents) and the platform.
//
// A device's identity is the URI SAN spiffe://kaldera/device/<id>, or the Common Name when there is no such SAN.
// Certificates are short-lived and renewed in place, so both sides reload their key pair from disk when the files
// change: renewal needs no restart.
package devicetls

import (
	"crypto/tls"
	"crypto/x509"
	"errors"
	"fmt"
	"net/url"
	"os"
	"strings"
	"sync"
	"time"
)

// SpiffePrefix is the URI SAN prefix of a device identity.
const SpiffePrefix = "spiffe://kaldera/device/"

// DeviceID returns the device identity a certificate carries.
func DeviceID(c *x509.Certificate) (string, bool) {
	for _, u := range c.URIs {
		if s := u.String(); strings.HasPrefix(s, SpiffePrefix) {
			id := strings.TrimPrefix(s, SpiffePrefix)
			return id, validID(id)
		}
	}
	return c.Subject.CommonName, validID(c.Subject.CommonName)
}

// DeviceURI is the URI SAN for a device ID, for issuing certificates.
func DeviceURI(id string) *url.URL {
	u, _ := url.Parse(SpiffePrefix + id)
	return u
}

func validID(id string) bool {
	if id == "" || len(id) > 64 {
		return false
	}
	for _, r := range id {
		if !(r >= 'a' && r <= 'z' || r >= 'A' && r <= 'Z' || r >= '0' && r <= '9' || r == '-' || r == '_' || r == '.') {
			return false
		}
	}
	return true
}

// keyPair reloads a certificate and key when either file changes.
type keyPair struct {
	cert, key string
	mu        sync.Mutex
	loaded    *tls.Certificate
	mtime     time.Time
}

func (k *keyPair) get() (*tls.Certificate, error) {
	k.mu.Lock()
	defer k.mu.Unlock()
	m := latest(k.cert, k.key)
	if k.loaded != nil && !m.After(k.mtime) {
		return k.loaded, nil
	}
	c, err := tls.LoadX509KeyPair(k.cert, k.key)
	if err != nil {
		if k.loaded != nil {
			return k.loaded, nil // a renewal half-written: keep serving the previous pair
		}
		return nil, err
	}
	k.loaded, k.mtime = &c, m
	return k.loaded, nil
}

func latest(files ...string) time.Time {
	var t time.Time
	for _, f := range files {
		if st, err := os.Stat(f); err == nil && st.ModTime().After(t) {
			t = st.ModTime()
		}
	}
	return t
}

func pool(file string) (*x509.CertPool, error) {
	b, err := os.ReadFile(file)
	if err != nil {
		return nil, err
	}
	p := x509.NewCertPool()
	if !p.AppendCertsFromPEM(b) {
		return nil, fmt.Errorf("devicetls: no certificates in %s", file)
	}
	return p, nil
}

// ServerConfig requires a client certificate signed by a CA in clientCAFile, and serves certFile and keyFile.
// A new client CA needs a restart; server certificates are reloaded when renewed.
func ServerConfig(certFile, keyFile, clientCAFile string) (*tls.Config, error) {
	if certFile == "" || keyFile == "" || clientCAFile == "" {
		return nil, errors.New("devicetls: server certificate, key and client CA are all required")
	}
	cas, err := pool(clientCAFile)
	if err != nil {
		return nil, err
	}
	kp := &keyPair{cert: certFile, key: keyFile}
	if _, err := kp.get(); err != nil {
		return nil, err
	}
	return &tls.Config{
		MinVersion: tls.VersionTLS12,
		ClientAuth: tls.RequireAndVerifyClientCert,
		ClientCAs:  cas,
		GetCertificate: func(*tls.ClientHelloInfo) (*tls.Certificate, error) {
			return kp.get()
		},
		VerifyPeerCertificate: func(_ [][]byte, chains [][]*x509.Certificate) error {
			if len(chains) == 0 || len(chains[0]) == 0 {
				return errors.New("devicetls: no verified client certificate")
			}
			if _, ok := DeviceID(chains[0][0]); !ok {
				return errors.New("devicetls: the client certificate carries no valid device ID")
			}
			return nil
		},
	}, nil
}

// ClientConfig presents certFile and keyFile and trusts the platform's server certificate from caFile. caFile may
// be empty to use the system roots.
func ClientConfig(certFile, keyFile, caFile string) (*tls.Config, error) {
	if certFile == "" || keyFile == "" {
		return nil, errors.New("devicetls: client certificate and key are required")
	}
	kp := &keyPair{cert: certFile, key: keyFile}
	if _, err := kp.get(); err != nil {
		return nil, err
	}
	cfg := &tls.Config{
		MinVersion: tls.VersionTLS12,
		GetClientCertificate: func(*tls.CertificateRequestInfo) (*tls.Certificate, error) {
			return kp.get()
		},
	}
	if caFile != "" {
		cas, err := pool(caFile)
		if err != nil {
			return nil, err
		}
		cfg.RootCAs = cas
	}
	return cfg, nil
}

// PeerDevice returns the verified device ID of a TLS connection state, if any.
func PeerDevice(cs *tls.ConnectionState) (string, bool) {
	if cs == nil || len(cs.VerifiedChains) == 0 || len(cs.VerifiedChains[0]) == 0 {
		return "", false
	}
	return DeviceID(cs.VerifiedChains[0][0])
}
