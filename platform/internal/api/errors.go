package api

import (
	"fmt"
	"strings"

	"github.com/openkaldera/kaldera/platform/internal/apierr"
)

// Error is a refused request.
type Error struct {
	Code    apierr.Code
	Message string
	// Field is the field or parameter at fault, when it is one.
	Field   string
	Details map[string]any
}

func (e *Error) Error() string { return e.Message }

// Refuse stops the request with a code of the catalogue (contracts/errors.yaml). The other refusals are short for it.
func Refuse(code apierr.Code, format string, a ...any) {
	panic(&Error{Code: code, Message: fmt.Sprintf(format, a...)})
}

// RefuseWith is Refuse with facts a program needs to go on, such as the id of the one that exists.
func RefuseWith(code apierr.Code, details map[string]any, msg string) {
	panic(&Error{Code: code, Message: msg, Details: details})
}

// Required refuses a request without field.
func Required(field string) { Missing(field, "%s is required", field) }

// Missing is Required in other words.
func Missing(field, format string, a ...any) {
	panic(&Error{Code: apierr.FieldRequired, Message: fmt.Sprintf(format, a...), Field: field})
}

// BadField refuses the value of one field or parameter. The message names it too.
func BadField(field, format string, a ...any) {
	panic(&Error{Code: apierr.InvalidField, Message: fmt.Sprintf(format, a...), Field: field})
}

// Bad refuses a request that is wrong as a whole; BadField is for one field.
func Bad(format string, a ...any) { Refuse(apierr.InvalidRequest, format, a...) }

// NotFound names what is missing, such as NotFound("alarm", id).
func NotFound(what ...string) { Refuse(apierr.NotFound, "%s not found", strings.Join(what, " ")) }
