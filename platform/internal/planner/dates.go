package planner

import (
	"regexp"
	"time"
)

// Days are calendar days, YYYY-MM-DD, in the service's time zone: due dates are days, not instants.

const dayLayout = "2006-01-02"

var dayRe = regexp.MustCompile(`^\d{4}-\d{2}-\d{2}$`)

func isDay(s string) bool {
	if !dayRe.MatchString(s) {
		return false
	}
	_, err := time.Parse(dayLayout, s)
	return err == nil
}

func parseDay(d string) time.Time {
	t, _ := time.Parse(dayLayout, d)
	return t
}

func dayOf(t time.Time) string { return t.Format(dayLayout) }

func addDays(d string, n int) string { return dayOf(parseDay(d).AddDate(0, 0, n)) }

// addMonths keeps the day of the month, or the month's last day when it is shorter (31 January + 1 month is 28 or
// 29 February).
func addMonths(d string, n int) string {
	t := parseDay(d)
	first := time.Date(t.Year(), t.Month(), 1, 0, 0, 0, 0, time.UTC).AddDate(0, n, 0)
	last := first.AddDate(0, 1, -1).Day()
	return dayOf(first.AddDate(0, 0, min(t.Day(), last)-1))
}

func daysBetween(a, b string) int {
	return int(parseDay(b).Sub(parseDay(a)).Hours() / 24)
}

func addInterval(d string, every int, unit string) string {
	switch unit {
	case "month":
		return addMonths(d, every)
	case "week":
		return addDays(d, every*7)
	}
	return addDays(d, every)
}

func nextDue(lastDone *string, every int, unit string) *string {
	if lastDone == nil {
		return nil
	}
	d := addInterval(*lastDone, every, unit)
	return &d
}

func maintenanceState(next *string, today string) string {
	switch {
	case next == nil:
		return "never"
	case *next < today:
		return "overdue"
	case daysBetween(today, *next) <= dueSoonDays:
		return "due_soon"
	}
	return "ok"
}

func ptr[T any](v T) *T { return &v }
