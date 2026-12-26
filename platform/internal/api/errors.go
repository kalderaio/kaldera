package api

import (
	"fmt"
	"net/http"
	"strings"
)

// Error is a refused request.
type Error struct {
	Status  int
	Message string
}

func (e *Error) Error() string { return e.Message }

// Fail refuses the request. The other refusals are short for it.
func Fail(status int, msg string) { panic(&Error{status, msg}) }

func Bad(format string, a ...any) { Fail(http.StatusBadRequest, fmt.Sprintf(format, a...)) }

func Invalid(format string, a ...any) {
	Fail(http.StatusUnprocessableEntity, fmt.Sprintf(format, a...))
}

func Conflict(format string, a ...any) { Fail(http.StatusConflict, fmt.Sprintf(format, a...)) }

func Forbidden(msg string) { Fail(http.StatusForbidden, msg) }

// NotFound names what is missing, such as NotFound("alarm", id).
func NotFound(what ...string) { Fail(http.StatusNotFound, strings.Join(what, " ")+" not found") }

type answered struct{}

// Answered stops an operation that has already written its response.
func Answered() { panic(answered{}) }
