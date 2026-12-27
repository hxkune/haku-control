// SPDX-License-Identifier: GPL-3.0-only
// The first-run guide's test light on a light that has white only (main.c app_test).
#pragma once

// The test level of a white-only light: a steady, gentle step from what it shows when the test starts (never full).
static inline float test_level(float now) { return now > 0.45f ? 0.15f : 0.65f; }
