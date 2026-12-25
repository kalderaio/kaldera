package scream

import (
	"hash/fnv"
	"math"
)

// Synthetic signals for the simulator and the end-to-end verifier. A sample is a pure function of the stream
// and its index since the simulation epoch, so the verifier can recompute exactly what the archive must hold.
//
// The signal is a slow sine plus pseudo-random noise, with a large burst every 600 samples. The bursts push
// differences beyond 16 bits, so every GCF difference size and several Steim-2 packings are exercised.

// SynthSample returns sample i of a stream.
func SynthSample(systemID, streamID string, i int64) int32 {
	seed := streamSeed(systemID, streamID)
	base := 5000 * math.Sin(2*math.Pi*float64(i)/370+float64(seed%97))
	noise := float64(int64(mix(seed^uint64(i))%601) - 300)
	v := base + noise
	if i%600 >= 550 { // burst
		v += float64(int64(mix(seed+uint64(i)*31)%(1<<21)) - 1<<20)
	}
	return int32(v)
}

// SynthBlock returns samples [first, first+n) of a stream.
func SynthBlock(systemID, streamID string, first int64, n int) []int32 {
	out := make([]int32, n)
	for k := range out {
		out[k] = SynthSample(systemID, streamID, first+int64(k))
	}
	return out
}

func streamSeed(systemID, streamID string) uint64 {
	h := fnv.New64a()
	h.Write([]byte(systemID))
	h.Write([]byte{0})
	h.Write([]byte(streamID))
	return h.Sum64()
}

// mix is splitmix64's finaliser: a fast, well-distributed hash of one word.
func mix(z uint64) uint64 {
	z += 0x9e3779b97f4a7c15
	z = (z ^ (z >> 30)) * 0xbf58476d1ce4e5b9
	z = (z ^ (z >> 27)) * 0x94d049bb133111eb
	return z ^ (z >> 31)
}
