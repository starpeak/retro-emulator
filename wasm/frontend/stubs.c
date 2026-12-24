/* Functions that libretro-common expects from the frontend under Emscripten.
   We run frame by frame on demand, waiting is never needed. */
void retro_sleep(unsigned msec) { (void)msec; }
