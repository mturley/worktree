# Host-side tests for the pure C units (no pebble.h). Run: make -C pebble/test/c
SRC := ../../src/c
CFLAGS := -std=c99 -Wall -Wextra -Werror -g -fsanitize=address,undefined -fno-sanitize-recover=all -I$(SRC)
UNITS := $(SRC)/rowstore.c $(SRC)/reltime.c $(SRC)/filters.c $(SRC)/reqid.c $(SRC)/reqwait.c $(SRC)/home_cache.c $(SRC)/task_box.c $(SRC)/task_view.c $(SRC)/rowskip.c

.PHONY: test clean
test: test_main
	./test_main

test_main: test_main.c $(UNITS) $(wildcard $(SRC)/*.h)
	$(CC) $(CFLAGS) -o $@ test_main.c $(UNITS)

clean:
	rm -f test_main
