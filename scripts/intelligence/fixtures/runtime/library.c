/* The library beside server.c, as llama.cpp keeps its code in libraries beside llama-server. */
#include <stdio.h>

int answer(char *out, size_t size, const char *text, const char *model) {
  size_t used = snprintf(out, size, "{\"content\":\"");
  for (; *text && used + 200 < size; text++) used += snprintf(out + used, size - used, *text == '"' || *text == '\\' ? "\\%c" : "%c", *text);
  return used + snprintf(out + used, size - used, "\",\"tokens\":[1,2,3],\"model\":\"%s\",\"truncated\":false,\"timings\":{\"predicted_per_second\":42.5}}", model);
}
