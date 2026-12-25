package sdi12

import "github.com/openkaldera/kaldera/edge/driver"

func init() {
	driver.Register("sdi12", func(e driver.Env) (driver.Driver, error) { return &Driver{StationID: e.StationID}, nil })
}
