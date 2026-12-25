package main

import "testing"

func TestChArrayEscapes(t *testing.T) {
	got := chArray([]string{"FDSN:XX_ST01_CM_Y_I_V", `a'b\c`})
	if want := `['FDSN:XX_ST01_CM_Y_I_V','a\'b\\c']`; got != want {
		t.Fatalf("got %s, want %s", got, want)
	}
}
