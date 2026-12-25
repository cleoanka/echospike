"""Leaky integrate-and-fire networks, vectorised over a whole population.

Shapes: P genomes, A arenas per genome, T substeps per ping. A genome set is a dict of
float32 arrays with leading axis P, so a batched matmul evaluates every brain at once.
"""
import numpy as np

N_MOTOR = 4  # forward, brake, left, right
TH_MIN = 0.3


def init_genomes(rng, pop, n_in, n_hid, sigma=0.1):
    """Random, unstructured brains; a per-genome threshold gain spreads them from calm to manic."""
    def normal(scale, *shape, mean=0.0):
        return rng.normal(mean, scale, (pop, *shape)).astype(np.float32)
    gain = np.exp(rng.normal(0, 0.4, (pop, 1))).astype(np.float32)
    return {
        "w_in": normal(0.6, n_in, n_hid),
        "w_rec": normal(1.2 / np.sqrt(n_hid), n_hid, n_hid),
        "w_out": normal(1.5 / np.sqrt(n_hid), n_hid, N_MOTOR),
        "bias_h": normal(0.15, n_hid, mean=0.15),
        "bias_m": normal(0.15, N_MOTOR, mean=0.1),
        "th_h": np.maximum(gain * normal(0.2, n_hid, mean=1.0), TH_MIN),
        "th_m": np.maximum(normal(0.2, N_MOTOR, mean=1.0), TH_MIN),
        "sigma": np.full(pop, sigma, np.float32),
    }


class LIFPopulation:
    """State of P x A networks; membrane potentials persist from ping to ping."""

    def __init__(self, genomes, n_arenas, decay):
        self.g = genomes
        self.decay = np.float32(decay)
        pop, _, n_hid = genomes["w_in"].shape
        self.v_h = np.zeros((pop, n_arenas, n_hid), np.float32)
        self.s_h = np.zeros_like(self.v_h)
        self.v_m = np.zeros((pop, n_arenas, N_MOTOR), np.float32)

    def _fire(self, v, current, th):
        """One LIF update: leak, integrate, spike, reset to zero. Returns (v_peak, spikes, v)."""
        v = v * self.decay + current
        s = (v >= th).astype(np.float32)
        return v, s, v * (1 - s)

    def ping(self, in_spk):
        """Run T substeps on input spikes (P,A,T,n_in); return hidden/motor spikes and hidden v."""
        g = self.g
        pop, n_ar, T, n_in = in_spk.shape
        n_hid = self.v_h.shape[-1]
        drive = (in_spk.reshape(pop, n_ar * T, n_in) @ g["w_in"]).reshape(pop, n_ar, T, n_hid)
        drive += g["bias_h"][:, None, None]
        th_h = g["th_h"][:, None]
        hid, volt = np.empty_like(drive), np.empty_like(drive)
        for t in range(T):
            volt[:, :, t], self.s_h, self.v_h = self._fire(
                self.v_h, drive[:, :, t] + self.s_h @ g["w_rec"], th_h)
            hid[:, :, t] = self.s_h
        drive = (hid.reshape(pop, n_ar * T, n_hid) @ g["w_out"]).reshape(pop, n_ar, T, N_MOTOR)
        drive += g["bias_m"][:, None, None]
        th_m = g["th_m"][:, None]
        mot = np.empty_like(drive)
        for t in range(T):
            _, mot[:, :, t], self.v_m = self._fire(self.v_m, drive[:, :, t], th_m)
        return hid, mot, volt
