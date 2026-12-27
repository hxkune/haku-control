// SPDX-License-Identifier: GPL-3.0-only
// Checks for the guide's test light (src/testlight.h): the step a white-only light makes is gentle and steady.
//   build.cmd's environment, then: cl /nologo /Isrc tools\sim\testlight_test.c /Fe:%TEMP%\testlight_test.exe && %TEMP%\testlight_test.exe
#include "../../src/testlight.h"
#include <stdio.h>

static int fails;
#define CHECK(c, what) do { if (!(c)) { printf("FAIL %s\n", what); fails++; } else printf("ok   %s\n", what); } while (0)

int main(void) {
    // white-only lights: one steady step, never to full, never to black
    CHECK(test_level(1.0f) == 0.15f && test_level(0.8f) == 0.15f, "a bright white light dims");
    CHECK(test_level(0.0f) == 0.65f && test_level(0.3f) == 0.65f, "a dim or off one comes up, not to full");
    printf(fails ? "%d FAILED\n" : "all ok\n", fails);
    return fails != 0;
}
