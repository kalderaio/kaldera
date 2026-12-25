package modbus

import "github.com/openkaldera/kaldera/edge/driver"

func init() {
	driver.Register("modbus", func(e driver.Env) (driver.Driver, error) { return &Driver{StationID: e.StationID}, nil })
}
