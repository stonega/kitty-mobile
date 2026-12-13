#include <jni.h>
#include <stdint.h>
#include <string.h>
#include "KittyEngine.h"

#define METHOD(name) Java_expo_modules_kittydictation_Engine_##name

JNIEXPORT jlong JNICALL METHOD(open)(JNIEnv *env, jobject self, jstring model, jstring vad, jstring lang) {
    const char *a = (*env)->GetStringUTFChars(env, model, NULL);
    const char *v = (*env)->GetStringUTFChars(env, vad, NULL);
    const char *l = (*env)->GetStringUTFChars(env, lang, NULL);
    KittyEngine *e = a && v && l ? kitty_open(a, v, l) : NULL;
    if (a) (*env)->ReleaseStringUTFChars(env, model, a);
    if (v) (*env)->ReleaseStringUTFChars(env, vad, v);
    if (l) (*env)->ReleaseStringUTFChars(env, lang, l);
    return (jlong)(intptr_t)e;
}

// Rust returns UTF-8, not JNI's modified UTF-8.
static jbyteArray events(JNIEnv *env, const char *json) {
    if (!json) return NULL;
    jsize n = (jsize)strlen(json);
    jbyteArray bytes = (*env)->NewByteArray(env, n);
    if (bytes) (*env)->SetByteArrayRegion(env, bytes, 0, n, (const jbyte *)json);
    return bytes;
}

JNIEXPORT jbyteArray JNICALL METHOD(feed)(JNIEnv *env, jobject self, jlong ptr, jshortArray pcm, jint count) {
    jshort audio[1600];
    float samples[1600];
    if (count < 1 || count > 1600) return NULL;
    (*env)->GetShortArrayRegion(env, pcm, 0, count, audio);
    for (int i = 0; i < count; i++) samples[i] = audio[i] / 32768.0f;
    return events(env, kitty_feed((KittyEngine *)(intptr_t)ptr, samples, count));
}

JNIEXPORT jbyteArray JNICALL METHOD(finish)(JNIEnv *env, jobject self, jlong ptr) {
    return events(env, kitty_finish((KittyEngine *)(intptr_t)ptr));
}

JNIEXPORT void JNICALL METHOD(close)(JNIEnv *env, jobject self, jlong ptr) {
    kitty_close((KittyEngine *)(intptr_t)ptr);
}
