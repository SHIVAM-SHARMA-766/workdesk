package secret

import (
	"bytes"
	"crypto/rand"
	"testing"
)

func TestSealOpen(t *testing.T) {
	key := make([]byte, 32)
	rand.Read(key)
	b, err := New(key)
	if err != nil {
		t.Fatal(err)
	}
	ct, err := b.Seal([]byte("hunter2"), []byte("ctx:1"))
	if err != nil {
		t.Fatal(err)
	}
	pt, err := b.Open(ct, []byte("ctx:1"))
	if err != nil || !bytes.Equal(pt, []byte("hunter2")) {
		t.Fatalf("roundtrip failed: %q %v", pt, err)
	}
	if _, err := b.Open(ct, []byte("ctx:2")); err == nil {
		t.Fatal("wrong aad must fail")
	}
	ct[len(ct)-1] ^= 1
	if _, err := b.Open(ct, []byte("ctx:1")); err == nil {
		t.Fatal("tampered ciphertext must fail")
	}
	if _, err := New(key[:16]); err == nil {
		t.Fatal("short key must fail")
	}
}
