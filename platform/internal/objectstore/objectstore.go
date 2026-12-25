// Package objectstore is the platform's S3 client: Ceph RGW in production, SeaweedFS in the local stack. The
// waveform archive and registry attachments use it, each with its own bucket.
package objectstore

import (
	"bytes"
	"context"
	"crypto/tls"
	"crypto/x509"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"strings"
	"time"

	"github.com/minio/minio-go/v7"
	"github.com/minio/minio-go/v7/pkg/credentials"

	"github.com/openkaldera/kaldera/platform/internal/server"
)

var ErrNotFound = errors.New("objectstore: no such object")

// Config connects to an S3-compatible store.
type Config struct {
	Endpoint  string // host:port
	Bucket    string
	AccessKey string
	SecretKey string
	Region    string
	TLS       bool
	CAFile    string // optional PEM bundle that signs the endpoint's certificate (the region CA for Ceph RGW)
	MustExist bool   // refuse a missing bucket instead of creating it (a mistyped name must not look like an empty one)
}

// ConfigFromEnv reads S3_ENDPOINT, S3_BUCKET (default defaultBucket), S3_ACCESS_KEY, S3_SECRET_KEY, S3_REGION
// (default us-east-1), S3_TLS and S3_CA_FILE. It refuses development credentials, and plaintext, with KALDERA_ENV=production.
func ConfigFromEnv(defaultBucket string) (Config, error) {
	return ConfigFromEnvPrefix("", defaultBucket)
}

// ConfigFromEnvPrefix reads the same variables for a second store: BACKUP_ gives BACKUP_S3_ENDPOINT.
func ConfigFromEnvPrefix(prefix, defaultBucket string) (Config, error) {
	p := prefix + "S3_"
	c := Config{
		Endpoint:  os.Getenv(p + "ENDPOINT"),
		Bucket:    server.Addr(p+"BUCKET", defaultBucket),
		AccessKey: os.Getenv(p + "ACCESS_KEY"),
		SecretKey: os.Getenv(p + "SECRET_KEY"),
		Region:    server.Addr(p+"REGION", "us-east-1"),
		TLS:       os.Getenv(p+"TLS") == "true",
		CAFile:    os.Getenv(p + "CA_FILE"),
	}
	if c.Endpoint == "" || c.Bucket == "" || c.AccessKey == "" || c.SecretKey == "" {
		return c, fmt.Errorf("objectstore: %[1]sENDPOINT, %[1]sBUCKET, %[1]sACCESS_KEY and %[1]sSECRET_KEY are required", p)
	}
	if err := server.RefuseDevSecret(p+"SECRET_KEY", c.SecretKey); err != nil {
		return c, err
	}
	if server.Production() && !c.TLS {
		return c, fmt.Errorf("objectstore: %sTLS=true is required with KALDERA_ENV=production", p)
	}
	return c, nil
}

// Bucket is one bucket, addressed path-style (what Ceph RGW and SeaweedFS expect).
type Bucket struct {
	client *minio.Client
	name   string
}

// New connects and creates the bucket if it does not exist.
func New(ctx context.Context, c Config) (*Bucket, error) {
	opts := &minio.Options{
		Creds:        credentials.NewStaticV4(c.AccessKey, c.SecretKey, ""),
		Secure:       c.TLS,
		Region:       c.Region,
		BucketLookup: minio.BucketLookupPath,
	}
	if c.CAFile != "" {
		pem, err := os.ReadFile(c.CAFile)
		if err != nil {
			return nil, err
		}
		pool := x509.NewCertPool()
		if !pool.AppendCertsFromPEM(pem) {
			return nil, fmt.Errorf("objectstore: no certificates in %s", c.CAFile)
		}
		tr := http.DefaultTransport.(*http.Transport).Clone()
		tr.TLSClientConfig = &tls.Config{RootCAs: pool, MinVersion: tls.VersionTLS12}
		opts.Transport = tr
	}
	cl, err := minio.New(c.Endpoint, opts)
	if err != nil {
		return nil, err
	}
	ok, err := cl.BucketExists(ctx, c.Bucket)
	if err != nil {
		return nil, fmt.Errorf("objectstore: bucket %s: %w", c.Bucket, err)
	}
	if !ok && c.MustExist {
		return nil, fmt.Errorf("objectstore: bucket %s does not exist", c.Bucket)
	}
	if !ok {
		if err := cl.MakeBucket(ctx, c.Bucket, minio.MakeBucketOptions{Region: c.Region}); err != nil {
			// Another replica or service may create it at the same moment.
			switch minio.ToErrorResponse(err).Code {
			case "BucketAlreadyOwnedByYou", "BucketAlreadyExists":
			default:
				return nil, fmt.Errorf("objectstore: create bucket %s: %w", c.Bucket, err)
			}
		}
	}
	return &Bucket{client: cl, name: c.Bucket}, nil
}

func (b *Bucket) Name() string { return b.name }

func (b *Bucket) Put(ctx context.Context, key string, data []byte, contentType string) error {
	_, err := b.client.PutObject(ctx, b.name, key, bytes.NewReader(data), int64(len(data)),
		minio.PutObjectOptions{ContentType: contentType})
	return err
}

// PutReader writes an object of a known size from a stream (large files are never held in memory).
func (b *Bucket) PutReader(ctx context.Context, key string, r io.Reader, size int64, contentType string) error {
	_, err := b.client.PutObject(ctx, b.name, key, r, size, minio.PutObjectOptions{ContentType: contentType})
	return err
}

func (b *Bucket) Exists(ctx context.Context, key string) (bool, error) {
	_, err := b.client.StatObject(ctx, b.name, key, minio.StatObjectOptions{})
	if err == nil {
		return true, nil
	}
	if minio.ToErrorResponse(err).Code == "NoSuchKey" {
		return false, nil
	}
	return false, err
}

// Open streams an object. It returns ErrNotFound for a missing key.
func (b *Bucket) Open(ctx context.Context, key string) (io.ReadCloser, error) {
	obj, err := b.client.GetObject(ctx, b.name, key, minio.GetObjectOptions{})
	if err != nil {
		return nil, err
	}
	// GetObject is lazy: Stat makes the request, so a missing key is reported here and not mid-response.
	if _, err := obj.Stat(); err != nil {
		obj.Close()
		if minio.ToErrorResponse(err).Code == "NoSuchKey" {
			return nil, ErrNotFound
		}
		return nil, err
	}
	return obj, nil
}

// GetRange reads length bytes at offset.
func (b *Bucket) GetRange(ctx context.Context, key string, offset, length int64) ([]byte, error) {
	opts := minio.GetObjectOptions{}
	if err := opts.SetRange(offset, offset+length-1); err != nil {
		return nil, err
	}
	obj, err := b.client.GetObject(ctx, b.name, key, opts)
	if err != nil {
		return nil, err
	}
	defer obj.Close()
	data, err := io.ReadAll(obj)
	if err != nil {
		return nil, err
	}
	if int64(len(data)) != length {
		return nil, fmt.Errorf("objectstore: %s returned %d bytes, want %d", key, len(data), length)
	}
	return data, nil
}

// Size is an object's length; ErrNotFound for a missing key.
func (b *Bucket) Size(ctx context.Context, key string) (int64, error) {
	info, err := b.client.StatObject(ctx, b.name, key, minio.StatObjectOptions{})
	if err != nil {
		if minio.ToErrorResponse(err).Code == "NoSuchKey" {
			return 0, ErrNotFound
		}
		return 0, err
	}
	return info.Size, nil
}

// OpenRange streams length bytes from offset, as one ranged GET.
func (b *Bucket) OpenRange(ctx context.Context, key string, offset, length int64) (io.ReadCloser, error) {
	opts := minio.GetObjectOptions{}
	if err := opts.SetRange(offset, offset+length-1); err != nil {
		return nil, err
	}
	obj, err := b.client.GetObject(ctx, b.name, key, opts)
	if err != nil {
		return nil, err
	}
	if _, err := obj.Stat(); err != nil {
		obj.Close()
		if minio.ToErrorResponse(err).Code == "NoSuchKey" {
			return nil, ErrNotFound
		}
		return nil, err
	}
	return obj, nil
}

func (b *Bucket) Delete(ctx context.Context, key string) error {
	return b.client.RemoveObject(ctx, b.name, key, minio.RemoveObjectOptions{})
}

// Object is one listed object.
type Object struct {
	Key      string
	Size     int64
	Modified time.Time
	ETag     string
}

// List returns every object under prefix.
func (b *Bucket) List(ctx context.Context, prefix string) ([]Object, error) {
	var out []Object
	for o := range b.client.ListObjects(ctx, b.name, minio.ListObjectsOptions{Prefix: prefix, Recursive: true}) {
		if o.Err != nil {
			return nil, o.Err
		}
		out = append(out, Object{Key: o.Key, Size: o.Size, Modified: o.LastModified, ETag: strings.Trim(o.ETag, `"`)})
	}
	return out, nil
}

func (b *Bucket) Dirs(ctx context.Context, prefix string) ([]string, error) {
	var out []string
	for o := range b.client.ListObjects(ctx, b.name, minio.ListObjectsOptions{Prefix: prefix}) {
		if o.Err != nil {
			return nil, o.Err
		}
		if strings.HasSuffix(o.Key, "/") && o.Key != prefix {
			out = append(out, o.Key)
		}
	}
	return out, nil
}
