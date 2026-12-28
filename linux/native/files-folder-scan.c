// Linux helper for one verified local folder. Input is a byte path on stdin.
// Return bounded numeric totals and hex relative names. Never open regular files.
#define _GNU_SOURCE
#include <dirent.h>
#include <errno.h>
#include <fcntl.h>
#include <inttypes.h>
#include <limits.h>
#include <linux/openat2.h>
#include <signal.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/prctl.h>
#include <sys/resource.h>
#include <sys/stat.h>
#include <sys/syscall.h>
#include <time.h>
#include <unistd.h>

enum { FALLBACK = 1, CHANGED = 2, UNSUPPORTED = 3, MAX_DEPTH = 96, CHILDREN = 64, WATCHES = 32 };
struct totals {
    uint64_t items, files, folders, bytes, unreadable;
};

static char relative[PATH_MAX];
static unsigned children, watches;
static uint64_t entries, bytes, items, files, folders;
static int reported;
static struct timespec started;

static int changed(const struct stat *a, const struct stat *b)
{
    return a->st_dev != b->st_dev || a->st_ino != b->st_ino || a->st_mode != b->st_mode ||
           a->st_mtim.tv_sec != b->st_mtim.tv_sec || a->st_mtim.tv_nsec != b->st_mtim.tv_nsec ||
           a->st_ctim.tv_sec != b->st_ctim.tv_sec || a->st_ctim.tv_nsec != b->st_ctim.tv_nsec;
}

static void name_hex(void)
{
    for (const unsigned char *p = (const unsigned char *)relative; *p; ++p)
        printf("%02x", *p);
}

// R = root, C = direct child. Preserve the original stat for cache validation.
static void record(int depth, const struct stat *st, const struct totals *t)
{
    if (depth != 0 && (depth > 1 || children++ >= CHILDREN)) return;
    putchar(depth ? 'C' : 'R');
    if (depth) name_hex();
    printf(" %" PRIuMAX " %" PRIuMAX " %jd %ld %jd %ld %u"
           " %" PRIu64 " %" PRIu64 " %" PRIu64 " %" PRIu64 " %" PRIu64 "\n",
           (uintmax_t)st->st_dev, (uintmax_t)st->st_ino,
           (intmax_t)st->st_mtim.tv_sec, st->st_mtim.tv_nsec,
           (intmax_t)st->st_ctim.tv_sec, st->st_ctim.tv_nsec, (unsigned)st->st_mode,
           t->items, t->files, t->folders, t->bytes, t->unreadable);
}

static void checkpoint(void)
{
    if ((++entries & 255) != 0) return;
    if (!reported && entries >= 4096 && bytes) {
        printf("P %" PRIu64 "\n", bytes);
        fflush(stdout);
        reported = 1;
    }
    struct timespec now;
    if (clock_gettime(CLOCK_PROCESS_CPUTIME_ID, &now) != 0) exit(FALLBACK);
    if (now.tv_sec - started.tv_sec > 12 ||
        (now.tv_sec - started.tv_sec == 12 && now.tv_nsec >= started.tv_nsec)) {
        printf("L %" PRIu64 " %" PRIu64 " %" PRIu64 " %" PRIu64 "\n", items, files, folders, bytes);
        exit(0);
    }
}

static int open_entry(int parent, const char *name, int metadata)
{
    const struct open_how how = {
        .flags = O_CLOEXEC | O_NOFOLLOW | (metadata ? O_PATH : O_RDONLY | O_DIRECTORY),
        .resolve = RESOLVE_NO_SYMLINKS | (parent == AT_FDCWD ? 0 : RESOLVE_BENEATH | RESOLVE_NO_XDEV),
    };
    return syscall(SYS_openat2, parent, name, &how, sizeof(how));
}

static void walk(int fd, const struct stat *before, int depth, size_t length, struct totals *t)
{
    DIR *dir = fdopendir(fd);
    if (!dir) exit(FALLBACK);
    for (;;) {
        errno = 0;
        struct dirent *entry = readdir(dir);
        if (!entry) {
            if (errno) t->unreadable++;
            break;
        }
        const char *name = entry->d_name;
        if (!strcmp(name, ".") || !strcmp(name, "..")) continue;
        checkpoint();
        if (!depth) items++;
        t->items++;
        struct stat st;
        // A mount may have appeared since the host read its mount table.
        // Apply NO_XDEV before even fetching attributes. O_PATH cannot read data.
        const int metadata = open_entry(fd, name, 1);
        if (metadata < 0) {
            if (errno == ENOENT) exit(CHANGED);
            if (errno == EMFILE || errno == ENFILE) exit(FALLBACK);
            t->unreadable++;
            continue;
        }
        int status = fstat(metadata, &st);
        close(metadata);
        if (status < 0) { t->unreadable++; continue; }
        if (!S_ISDIR(st.st_mode)) {
            files++;
            t->files++;
            if (S_ISREG(st.st_mode)) {
                if (st.st_size < 0 || (uint64_t)st.st_size > UINT64_MAX - bytes) exit(FALLBACK);
                t->bytes += st.st_size;
                bytes += st.st_size;
            }
            continue;
        }

        folders++;
        t->folders++;
        const size_t offset = length + (length != 0), end = offset + strlen(name);
        if (depth >= MAX_DEPTH || end >= sizeof(relative)) exit(FALLBACK);
        const int child = open_entry(fd, name, 0);
        if (child < 0) {
            if (errno == ENOENT || errno == ELOOP || errno == ENOTDIR) exit(CHANGED);
            if (errno == EMFILE || errno == ENFILE) exit(FALLBACK);
            t->unreadable++;
            continue;
        }
        struct stat opened;
        if (fstat(child, &opened) != 0 || changed(&st, &opened)) exit(CHANGED);
        if (length) relative[length] = '/';
        memcpy(relative + offset, name, end - offset + 1);
        struct totals sub = {0};
        walk(child, &opened, depth + 1, end, &sub);
        relative[length] = 0;
        t->files += sub.files;
        t->folders += sub.folders;
        t->bytes += sub.bytes;
        t->unreadable += sub.unreadable;
    }
    struct stat after;
    if (fstat(fd, &after) != 0 || changed(before, &after)) exit(CHANGED);
    closedir(dir);
    if (depth > 1 && watches < WATCHES && length <= 1024) {
        watches++;
        putchar('W');
        name_hex();
        putchar('\n');
    }
    record(depth, before, t);
}

int main(void)
{
    // Don't continue a paused scan if the requesting process disappears.
    if (prctl(PR_SET_PDEATHSIG, SIGKILL) < 0 || getppid() == 1) return FALLBACK;
    (void)setpriority(PRIO_PROCESS, 0, 5);
    char path[PATH_MAX];
    size_t length = fread(path, 1, sizeof(path), stdin);
    if (length < 2 || length >= sizeof(path) || path[0] != '/' || memchr(path, 0, length) || ferror(stdin))
        return FALLBACK;
    path[length] = 0;
    if (clock_gettime(CLOCK_PROCESS_CPUTIME_ID, &started) != 0) return FALLBACK;
    int fd = open_entry(AT_FDCWD, path, 0);
    if (fd < 0 && (errno == ENOSYS || errno == EINVAL || errno == EPERM)) return UNSUPPORTED;
    struct stat root;
    if (fd < 0 || fstat(fd, &root) != 0) return FALLBACK;
    struct totals result = {0};
    walk(fd, &root, 0, 0, &result);
    return fflush(stdout) == 0 ? 0 : FALLBACK;
}
