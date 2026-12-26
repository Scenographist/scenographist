/* Holds a file mapped and changes it once told to, without a write that the file's times would show at once. */
#include <fcntl.h>
#include <sys/mman.h>
#include <unistd.h>

int main(int argc, char **argv) {
  char c;
  int fd = argc == 2 ? open(argv[1], O_RDWR) : -1;
  char *bytes = mmap(0, 1, PROT_READ | PROT_WRITE, MAP_SHARED, fd, 0);
  if (bytes == MAP_FAILED) return 1;
  *(volatile char *)bytes = *bytes; /* the page is now writable */
  if (write(1, "m", 1) != 1 || read(0, &c, 1) != 1) return 2;
  *(volatile char *)bytes = '#';
  return write(1, "c", 1) == 1 && read(0, &c, 1) >= 0 ? 0 : 3;
}
