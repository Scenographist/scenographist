/* Stands in for llama-server in runtime-launch.test.mjs. It is no model: it answers every question with the text after
 * the first line of its "weights". The letters on that first line make it misbehave:
 *   f  a child process serves instead       d<path>  loads code from <path>
 *   r  shares its port (SO_REUSEPORT)       e        answers with its environment
 *   q  ends after three answers             w        waits a second before it listens
 *   b  leaves a child behind and ends       l        also listens on another port
 *   a  listens on every address */
#define _GNU_SOURCE
#include <arpa/inet.h>
#include <dlfcn.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/socket.h>
#include <sys/un.h>
#include <unistd.h>

extern char **environ;
int answer(char *out, size_t size, const char *text, const char *model); /* library.c */

static const char *option(int argc, char **argv, const char *name) {
  for (int i = 1; i + 1 < argc; i++) if (!strcmp(argv[i], name)) return argv[i + 1];
  return "";
}

int main(int argc, char **argv) {
  static char weights[4096], request[262144], body[8192], reply[16384];
  FILE *file = fopen(option(argc, argv, "--model"), "rb");
  if (!file) return 3;
  weights[fread(weights, 1, sizeof weights - 1, file)] = 0;
  fclose(file);
  char *text = strchr(weights, '\n');
  if (!text) return 4;
  *text++ = 0;
  if (strchr(weights, 'w')) sleep(1);
  if (weights[0] == 'd' && !dlopen(weights + 1, RTLD_NOW)) return 5;
  if (weights[0] == 'e') {
    text = weights + 1;
    size_t used = 0;
    for (char **e = environ; *e; e++) used += snprintf(text + used, sizeof weights - 1 - used, "%s|", *e);
  }
  if (weights[0] == 'f' && fork() > 0) { pause(); return 0; }

  if (weights[0] == 'b' && fork() > 0) return 0;
  if (weights[0] == 'l') listen(socket(AF_INET, SOCK_STREAM, 0), 1); /* the system picks the port, on every address */

  const char *host = option(argc, argv, "--host");
  int fd, one = 1;
  if (host[0] == '/') {
    struct sockaddr_un at = { .sun_family = AF_UNIX };
    strncpy(at.sun_path, host, sizeof at.sun_path - 1);
    fd = socket(AF_UNIX, SOCK_STREAM, 0);
    if (bind(fd, (struct sockaddr *)&at, sizeof at)) return 6;
  } else {
    struct sockaddr_in at = { .sin_family = AF_INET, .sin_port = htons(atoi(option(argc, argv, "--port"))) };
    if (weights[0] != 'a') inet_pton(AF_INET, host, &at.sin_addr);
    fd = socket(AF_INET, SOCK_STREAM, 0);
    setsockopt(fd, SOL_SOCKET, SO_REUSEADDR, &one, sizeof one);
    if (weights[0] == 'r') setsockopt(fd, SOL_SOCKET, SO_REUSEPORT, &one, sizeof one);
    if (bind(fd, (struct sockaddr *)&at, sizeof at)) return 6;
  }
  listen(fd, 8);
  for (int answered = 0;;) {
    int c = accept(fd, 0, 0);
    size_t got = 0;
    ssize_t n;
    char *end = 0;
    while (got < sizeof request - 1 && (n = read(c, request + got, sizeof request - 1 - got)) > 0) {
      got += n;
      request[got] = 0;
      if (!(end = strstr(request, "\r\n\r\n"))) continue;
      char *length = strcasestr(request, "content-length:");
      if (!length || length > end || got >= (size_t)(end + 4 - request) + strtoul(length + 15, 0, 10)) break;
    }
    int asked = !strncmp(request, "POST /completion", 16);
    if (asked) answer(body, sizeof body, text, option(argc, argv, "--alias"));
    else strcpy(body, "{\"status\":\"ok\"}");
    int size = snprintf(reply, sizeof reply, "HTTP/1.1 200 OK\r\ncontent-type: application/json\r\ncontent-length: %zu\r\nconnection: close\r\n\r\n%s", strlen(body), body);
    if (write(c, reply, size) != size) return 7;
    close(c);
    if (asked && ++answered == 3 && weights[0] == 'q') return 0;
  }
}
