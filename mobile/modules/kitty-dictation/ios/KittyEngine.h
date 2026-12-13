#pragma once
#include <stddef.h>

// The capture worker owns the model and session. Returned UTF-8 is valid until the next call.
typedef struct KittyEngine KittyEngine;
KittyEngine *kitty_open(const char *model, const char *vad, const char *lang);
const char *kitty_feed(KittyEngine *engine, const float *samples, size_t count);
const char *kitty_finish(KittyEngine *engine);
void kitty_close(KittyEngine *engine);
