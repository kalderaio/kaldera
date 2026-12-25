package access

import (
	"bytes"
	"encoding/binary"
	"sort"
)

// An OpenSSH key revocation list (sshd's RevokedKeys), in the binary format of OpenSSH's PROTOCOL.krl. Only the
// certificate section is written, for any CA, revoking by serial and by key ID.
const (
	krlMagic          = 0x5353484b524c0a00 // "SSHKRL\n\0"
	krlFormatVersion  = 1
	krlSectionCerts   = 1
	krlCertSerialList = 0x20
	krlCertKeyID      = 0x23
)

// Revocation is one revoked certificate. A zero serial is not listed (OpenSSH does not allow it).
type Revocation struct {
	Serial uint64
	KeyID  string
}

// BuildKRL writes a KRL. version and generated are Unix seconds; the output depends only on its inputs, so equal
// lists give equal bytes (and ETags) on every replica.
func BuildKRL(revs []Revocation, version, generated uint64, comment string) []byte {
	var b bytes.Buffer
	putU64(&b, krlMagic)
	putU32(&b, krlFormatVersion)
	putU64(&b, version)
	putU64(&b, generated)
	putU64(&b, 0) // flags
	putString(&b, nil)
	putString(&b, []byte(comment))

	serials := map[uint64]bool{}
	ids := map[string]bool{}
	for _, r := range revs {
		if r.Serial != 0 {
			serials[r.Serial] = true
		}
		if r.KeyID != "" {
			ids[r.KeyID] = true
		}
	}
	if len(serials) == 0 && len(ids) == 0 {
		return b.Bytes()
	}

	var certs bytes.Buffer
	putString(&certs, nil) // ca_key: empty means certificates from any CA
	putString(&certs, nil) // reserved
	if len(serials) > 0 {
		sorted := make([]uint64, 0, len(serials))
		for s := range serials {
			sorted = append(sorted, s)
		}
		sort.Slice(sorted, func(i, j int) bool { return sorted[i] < sorted[j] })
		var list bytes.Buffer
		for _, s := range sorted {
			putU64(&list, s)
		}
		certs.WriteByte(krlCertSerialList)
		putString(&certs, list.Bytes())
	}
	if len(ids) > 0 {
		sorted := make([]string, 0, len(ids))
		for id := range ids {
			sorted = append(sorted, id)
		}
		sort.Strings(sorted)
		var list bytes.Buffer
		for _, id := range sorted {
			putString(&list, []byte(id))
		}
		certs.WriteByte(krlCertKeyID)
		putString(&certs, list.Bytes())
	}
	b.WriteByte(krlSectionCerts)
	putString(&b, certs.Bytes())
	return b.Bytes()
}

func putU64(b *bytes.Buffer, v uint64) { b.Write(binary.BigEndian.AppendUint64(nil, v)) }
func putU32(b *bytes.Buffer, v uint32) { b.Write(binary.BigEndian.AppendUint32(nil, v)) }
func putString(b *bytes.Buffer, s []byte) {
	putU32(b, uint32(len(s)))
	b.Write(s)
}
