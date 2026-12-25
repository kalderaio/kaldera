package iam

import (
	"errors"

	"golang.org/x/crypto/bcrypt"
)

// MinPasswordLength is enforced when passwords are set. bcrypt truncates at 72 bytes, so longer ones are refused.
const MinPasswordLength = 12
const maxPasswordBytes = 72

var (
	ErrWeakPassword = errors.New("password must be 12 to 72 bytes")
	ErrBadPassword  = errors.New("invalid email or password")
)

func HashPassword(pw string) (string, error) {
	if len(pw) < MinPasswordLength || len(pw) > maxPasswordBytes {
		return "", ErrWeakPassword
	}
	h, err := bcrypt.GenerateFromPassword([]byte(pw), bcrypt.DefaultCost)
	return string(h), err
}

func CheckPassword(hash, pw string) error {
	if err := bcrypt.CompareHashAndPassword([]byte(hash), []byte(pw)); err != nil {
		return ErrBadPassword
	}
	return nil
}
