/* C part of the libretro frontend: functions that libretro-common expects from the frontend under
   Emscripten, and what is hard to express in JavaScript. */
#include <stdarg.h>
#include <stdint.h>
#include <stdio.h>

/* We run frame by frame on demand, waiting is never needed. */
void retro_sleep(unsigned msec) { (void)msec; }

/* retro_log_printf_t is variadic; hence in C, output on stderr (printErr in the module). */
static void frontend_log(int level, const char *fmt, ...)
{
   static const char *names[] = { "DEBUG", "INFO", "WARN", "ERROR" };
   va_list ap;
   fprintf(stderr, "[%s] ", level >= 0 && level < 4 ? names[level] : "?");
   va_start(ap, fmt);
   vfprintf(stderr, fmt, ap);
   va_end(ap);
}

/* For RETRO_ENVIRONMENT_GET_LOG_INTERFACE: address of the log function in the table. */
uintptr_t frontend_log_callback(void) { return (uintptr_t)&frontend_log; }

/* RETRO_ENVIRONMENT_SET_KEYBOARD_CALLBACK: the core passes a function pointer
   retro_keyboard_event_t(bool down, unsigned keycode, uint32_t character, uint16_t mods). */
typedef void (*keyboard_event_t)(_Bool, unsigned, uint32_t, uint16_t);
void frontend_keyboard_event(uintptr_t fn, int down, unsigned keycode, unsigned character, unsigned mods)
{
   if (fn)
      ((keyboard_event_t)fn)(down != 0, keycode, character, (uint16_t)mods);
}
