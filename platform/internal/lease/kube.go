package lease

import (
	"bytes"
	"context"
	"crypto/tls"
	"crypto/x509"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/url"
	"os"
	"strings"
	"time"
)

const serviceAccountDir = "/var/run/secrets/kubernetes.io/serviceaccount"

// microTime is the Lease's time format (metav1.MicroTime).
const microTime = "2006-01-02T15:04:05.000000Z07:00"

// Kube is a Store on the Kubernetes API server.
type Kube struct {
	Base      string // https://host:port
	Namespace string
	Name      string
	HTTP      *http.Client
	Token     func() (string, error)
}

// InCluster is a Store with the pod's service account. The token is read on every request, as it rotates.
func InCluster(namespace, name string) (*Kube, error) {
	host, port := os.Getenv("KUBERNETES_SERVICE_HOST"), os.Getenv("KUBERNETES_SERVICE_PORT")
	if host == "" || port == "" {
		return nil, errors.New("lease: not in a Kubernetes pod (KUBERNETES_SERVICE_HOST is unset)")
	}
	ca, err := os.ReadFile(serviceAccountDir + "/ca.crt")
	if err != nil {
		return nil, fmt.Errorf("lease: service account CA: %w (is automountServiceAccountToken off?)", err)
	}
	pool := x509.NewCertPool()
	if !pool.AppendCertsFromPEM(ca) {
		return nil, errors.New("lease: no certificates in the service account CA")
	}
	return &Kube{
		Base:      "https://" + net.JoinHostPort(host, port),
		Namespace: namespace,
		Name:      name,
		HTTP:      &http.Client{Timeout: 5 * time.Second, Transport: &http.Transport{TLSClientConfig: &tls.Config{RootCAs: pool, MinVersion: tls.VersionTLS12}}},
		Token: func() (string, error) {
			b, err := os.ReadFile(serviceAccountDir + "/token")
			return strings.TrimSpace(string(b)), err
		},
	}, nil
}

type leaseObject struct {
	APIVersion string `json:"apiVersion"`
	Kind       string `json:"kind"`
	Metadata   struct {
		Name            string `json:"name"`
		Namespace       string `json:"namespace,omitempty"`
		ResourceVersion string `json:"resourceVersion,omitempty"`
	} `json:"metadata"`
	Spec struct {
		HolderIdentity       *string `json:"holderIdentity,omitempty"`
		LeaseDurationSeconds int     `json:"leaseDurationSeconds,omitempty"`
		AcquireTime          string  `json:"acquireTime,omitempty"`
		RenewTime            string  `json:"renewTime,omitempty"`
		LeaseTransitions     int     `json:"leaseTransitions"`
	} `json:"spec"`
}

func (k *Kube) object(r Record) leaseObject {
	var o leaseObject
	o.APIVersion, o.Kind = "coordination.k8s.io/v1", "Lease"
	o.Metadata.Name, o.Metadata.Namespace, o.Metadata.ResourceVersion = k.Name, k.Namespace, r.ResourceVersion
	holder := r.Holder
	o.Spec.HolderIdentity = &holder
	o.Spec.LeaseDurationSeconds = r.DurationSeconds
	if !r.AcquireTime.IsZero() {
		o.Spec.AcquireTime = r.AcquireTime.UTC().Format(microTime)
	}
	if !r.RenewTime.IsZero() {
		o.Spec.RenewTime = r.RenewTime.UTC().Format(microTime)
	}
	o.Spec.LeaseTransitions = r.Transitions
	return o
}

func record(o leaseObject) Record {
	r := Record{ResourceVersion: o.Metadata.ResourceVersion, DurationSeconds: o.Spec.LeaseDurationSeconds, Transitions: o.Spec.LeaseTransitions}
	if o.Spec.HolderIdentity != nil {
		r.Holder = *o.Spec.HolderIdentity
	}
	r.AcquireTime, _ = time.Parse(time.RFC3339Nano, o.Spec.AcquireTime)
	r.RenewTime, _ = time.Parse(time.RFC3339Nano, o.Spec.RenewTime)
	return r
}

func (k *Kube) do(ctx context.Context, method, path string, body any) (Record, error) {
	var rd io.Reader
	if body != nil {
		b, err := json.Marshal(body)
		if err != nil {
			return Record{}, err
		}
		rd = bytes.NewReader(b)
	}
	u := k.Base + "/apis/coordination.k8s.io/v1/namespaces/" + url.PathEscape(k.Namespace) + "/leases" + path
	req, err := http.NewRequestWithContext(ctx, method, u, rd)
	if err != nil {
		return Record{}, err
	}
	req.Header.Set("Accept", "application/json")
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	if k.Token != nil {
		tok, err := k.Token()
		if err != nil {
			return Record{}, fmt.Errorf("lease: token: %w", err)
		}
		req.Header.Set("Authorization", "Bearer "+tok)
	}
	resp, err := k.HTTP.Do(req)
	if err != nil {
		return Record{}, err
	}
	defer resp.Body.Close()
	data, _ := io.ReadAll(io.LimitReader(resp.Body, 1<<20))
	switch {
	case resp.StatusCode == http.StatusNotFound:
		return Record{}, ErrNotFound
	case resp.StatusCode == http.StatusConflict:
		return Record{}, ErrConflict
	case resp.StatusCode >= 300:
		return Record{}, fmt.Errorf("lease: %s %s: %s", method, k.Name, resp.Status)
	}
	var o leaseObject
	if err := json.Unmarshal(data, &o); err != nil {
		return Record{}, fmt.Errorf("lease: decode: %w", err)
	}
	return record(o), nil
}

func (k *Kube) Get(ctx context.Context) (Record, error) {
	return k.do(ctx, http.MethodGet, "/"+url.PathEscape(k.Name), nil)
}

func (k *Kube) Create(ctx context.Context, r Record) (Record, error) {
	r.ResourceVersion = ""
	return k.do(ctx, http.MethodPost, "", k.object(r))
}

func (k *Kube) Update(ctx context.Context, r Record) (Record, error) {
	return k.do(ctx, http.MethodPut, "/"+url.PathEscape(k.Name), k.object(r))
}
