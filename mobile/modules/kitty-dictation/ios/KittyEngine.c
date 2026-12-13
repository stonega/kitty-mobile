#include "KittyEngine.h"
#include <tinyasr.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <zlib.h>

struct KittyEngine {
    tinyasr_models *models;
    tinyasr_session *session;
};

// Files are SHA-256 checked before installation. Bound the allocation even on cache corruption.
static uint8_t *unpack(const char *path, size_t *length) {
    FILE *file = fopen(path, "rb");
    uint8_t tail[4];
    if (!file) return NULL;
    int ok = fseek(file, -4, SEEK_END) == 0 && fread(tail, 1, 4, file) == 4;
    fclose(file);
    if (!ok) return NULL;
    uint32_t size = tail[0] | (tail[1] << 8) | (tail[2] << 16) | ((uint32_t)tail[3] << 24);
    if (!size || size > 64 * 1024 * 1024) return NULL;
    gzFile gzip = gzopen(path, "rb");
    if (!gzip) return NULL;
    uint8_t *data = malloc(size);
    ok = data && gzread(gzip, data, size) == (int)size && gzgetc(gzip) == -1 && gzeof(gzip);
    if (gzclose(gzip) != Z_OK || !ok) {
        free(data);
        return NULL;
    }
    *length = size;
    return data;
}

KittyEngine *kitty_open(const char *model, const char *vad, const char *lang) {
    size_t n, m;
    uint8_t *a = unpack(model, &n);
    uint8_t *v = unpack(vad, &m);
    char error[256];
    tinyasr_models *models = a && v ? tinyasr_load(a, n, v, m, error, sizeof error) : NULL;
    free(a);
    free(v);
    if (!models) return NULL;
    int supported = 0;
    for (uint32_t i = 0; i < tinyasr_lang_count(models); ++i) {
        if (strcmp(tinyasr_lang(models, i), lang) == 0) supported = 1;
    }
    KittyEngine *e = supported ? calloc(1, sizeof(KittyEngine)) : NULL;
    if (!e) {
        tinyasr_free(models);
        return NULL;
    }
    e->models = models;
    tinyasr_set_threads(models, 2);
    e->session = tinyasr_session_new(models, lang, lang, NULL, 4, 0);
    if (!e->session) { kitty_close(e); return NULL; }
    return e;
}

const char *kitty_feed(KittyEngine *e, const float *samples, size_t count) {
    return tinyasr_session_push(e->session, samples, count);
}

const char *kitty_finish(KittyEngine *e) {
    return tinyasr_session_finish(e->session);
}

void kitty_close(KittyEngine *e) {
    if (!e) return;
    tinyasr_session_free(e->session);
    tinyasr_free(e->models);
    free(e);
}
