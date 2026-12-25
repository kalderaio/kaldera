// Package kafkaconn builds Kafka connections with TLS client certificates, as the Strimzi listener requires.
// Every Kafka client in the platform uses it.
//
// Environment:
//
//	KAFKA_TLS_CA_FILE     CA that signed the brokers' certificates (Strimzi cluster CA)
//	KAFKA_TLS_CERT_FILE   this service's client certificate (Strimzi KafkaUser secret, user.crt)
//	KAFKA_TLS_KEY_FILE    its key (user.key)
//
// With none of them set, connections are plaintext, which is the local development stack. With
// KALDERA_ENV=production, plaintext is refused.
package kafkaconn

import (
	"crypto/tls"
	"crypto/x509"
	"errors"
	"fmt"
	"os"
	"time"

	kafka "github.com/segmentio/kafka-go"

	"github.com/openkaldera/kaldera/platform/internal/server"
)

// TLSConfig returns the client TLS configuration, or nil for plaintext.
func TLSConfig() (*tls.Config, error) {
	ca, cert, key := os.Getenv("KAFKA_TLS_CA_FILE"), os.Getenv("KAFKA_TLS_CERT_FILE"), os.Getenv("KAFKA_TLS_KEY_FILE")
	if ca == "" && cert == "" && key == "" {
		if server.Production() {
			return nil, errors.New("kafkaconn: KAFKA_TLS_* must be set with KALDERA_ENV=production; plaintext Kafka is refused")
		}
		return nil, nil
	}
	if ca == "" || cert == "" || key == "" {
		return nil, errors.New("kafkaconn: set all of KAFKA_TLS_CA_FILE, KAFKA_TLS_CERT_FILE and KAFKA_TLS_KEY_FILE")
	}
	pem, err := os.ReadFile(ca)
	if err != nil {
		return nil, fmt.Errorf("kafkaconn: CA: %w", err)
	}
	pool := x509.NewCertPool()
	if !pool.AppendCertsFromPEM(pem) {
		return nil, fmt.Errorf("kafkaconn: no certificates in %s", ca)
	}
	pair, err := tls.LoadX509KeyPair(cert, key)
	if err != nil {
		return nil, fmt.Errorf("kafkaconn: client certificate: %w", err)
	}
	return &tls.Config{RootCAs: pool, Certificates: []tls.Certificate{pair}, MinVersion: tls.VersionTLS12}, nil
}

// Dialer returns a dialer for readers and direct connections.
func Dialer() (*kafka.Dialer, error) {
	t, err := TLSConfig()
	if err != nil {
		return nil, err
	}
	return &kafka.Dialer{Timeout: 10 * time.Second, DualStack: true, TLS: t}, nil
}

// Transport returns a transport for writers.
func Transport() (*kafka.Transport, error) {
	t, err := TLSConfig()
	if err != nil {
		return nil, err
	}
	return &kafka.Transport{DialTimeout: 10 * time.Second, TLS: t}, nil
}
