package iam

import "testing"

// Every embedded migration must load and pass lint. This runs in CI without a database.
func TestMigrationsLint(t *testing.T) {
	ms, err := Migrations()
	if err != nil {
		t.Fatal(err)
	}
	if len(ms) == 0 {
		t.Fatal("no migrations")
	}
}
