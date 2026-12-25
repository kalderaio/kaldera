package release

import (
	"crypto/ed25519"
	"strings"
	"testing"
)

func keys(t *testing.T) (ed25519.PrivateKey, []ed25519.PublicKey, string) {
	t.Helper()
	privText, pubText, err := GenerateKey()
	if err != nil {
		t.Fatal(err)
	}
	priv, err := ParsePrivateKey(privText)
	if err != nil {
		t.Fatal(err)
	}
	pubs, err := ParsePublicKeys("# release key\n" + pubText + "\n")
	if err != nil {
		t.Fatal(err)
	}
	return priv, pubs, pubText
}

func TestSignatureCoversEveryField(t *testing.T) {
	priv, pubs, _ := keys(t)
	sha := strings.Repeat("ab", 32)
	sig := Sign(priv, Standard, "0.2.0", "linux-arm64", sha)
	if err := Verify(pubs, Standard, "0.2.0", "linux-arm64", strings.ToUpper(sha), sig); err != nil {
		t.Fatal(err)
	}
	for name, args := range map[string][4]string{
		"flavor":   {"acme", "0.2.0", "linux-arm64", sha},
		"version":  {Standard, "0.2.1", "linux-arm64", sha},
		"platform": {Standard, "0.2.0", "linux-armv7", sha},
		"bytes":    {Standard, "0.2.0", "linux-arm64", strings.Repeat("cd", 32)},
	} {
		if err := Verify(pubs, args[0], args[1], args[2], args[3], sig); err == nil {
			t.Errorf("a signature moved to another %s verified", name)
		}
	}
	if err := Verify(pubs, Standard, "0.2.0", "linux-arm64", sha, "not base64!"); err == nil {
		t.Error("garbage verified")
	}
}

func TestAnyTrustedKeyVerifies(t *testing.T) {
	oldPriv, _, oldPub := keys(t)
	_, _, newPub := keys(t)
	pubs, err := ParsePublicKeys(newPub + "\n" + oldPub)
	if err != nil {
		t.Fatal(err)
	}
	sha := strings.Repeat("ef", 32)
	if err := Verify(pubs, Standard, "1.0.0", "linux-amd64", sha, Sign(oldPriv, Standard, "1.0.0", "linux-amd64", sha)); err != nil {
		t.Fatal("a release signed with the outgoing key was refused during the change of keys")
	}
	otherPriv, _, _ := keys(t)
	if err := Verify(pubs, Standard, "1.0.0", "linux-amd64", sha, Sign(otherPriv, Standard, "1.0.0", "linux-amd64", sha)); err == nil {
		t.Fatal("a release signed with an untrusted key verified")
	}
}

func TestCheckAndParse(t *testing.T) {
	if Check("0.2.0-rc.1", "linux-armv7") != nil || Check("../x", "linux-arm64") == nil || Check("1.0", "linux") == nil {
		t.Fatal("check")
	}
	if CheckAgent("acme-counter", "1.0.0", "linux-arm64") != nil || CheckAgent("Acme/x", "1.0.0", "linux-arm64") == nil || CheckAgent("", "1.0.0", "linux-arm64") == nil {
		t.Fatal("flavor check")
	}
	if _, err := ParsePublicKeys("# nothing\n"); err == nil {
		t.Fatal("an empty key file was accepted")
	}
	if _, err := ParsePrivateKey("ed25519-private:short"); err == nil {
		t.Fatal("a bad private key was accepted")
	}
}

func TestProgramSignaturesAreTheirOwn(t *testing.T) {
	priv, pubs, _ := keys(t)
	sha := strings.Repeat("ab", 32)
	sig := SignProgram(priv, "so2-sensor", "1.0.0", "any", sha)
	if err := VerifyProgram(pubs, "so2-sensor", "1.0.0", "any", sha, sig); err != nil {
		t.Fatal(err)
	}
	if VerifyProgram(pubs, "other", "1.0.0", "any", sha, sig) == nil {
		t.Fatal("a signature moved to another program verified")
	}
	if Verify(pubs, Standard, "1.0.0", "any", sha, sig) == nil {
		t.Fatal("a program signature passed as an agent signature")
	}
	if VerifyProgram(pubs, "so2-sensor", "1.0.0", "any", sha, Sign(priv, Standard, "1.0.0", "any", sha)) == nil {
		t.Fatal("an agent signature passed as a program signature")
	}
	if CheckProgram("so2-sensor", "1.0.0", "any") != nil || CheckProgram("agent", "1.0.0", "any") == nil || CheckProgram("../x", "1", "any") == nil {
		t.Fatal("program name check")
	}
}
