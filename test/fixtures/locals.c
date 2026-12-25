/* Variables of every kind for test/c-locals.cjs. Built with "npm run build:amiga-programs". */
#include <exec/types.h>

enum Mood { CALM, HAPPY = 5, ANGRY };
struct Node {
    struct Node *next;
    UBYTE kind;
    enum Mood mood;
    unsigned int low : 3, middle : 7;
    int minus : 4;
    WORD points[3];
};
union Both { ULONG whole; UWORD halves[2]; };

volatile LONG total;
static struct Node last = { 0, 7, ANGRY, 5, 100, -3, { -1, 2, -3 } };
static UBYTE big[300];

static inline __attribute__((always_inline)) LONG twice(LONG once)
{
    LONG result = once * 2;
    total += result;
    return result;
}

__attribute__((noinline)) LONG depth(struct Node *node, WORD level)
{
    static UWORD calls;
    BYTE small = -level;
    calls++;
    if (node->next)
        return depth(node->next, level + 1) + small;
    {
        LONG level = 1000;                       /* hides the parameter */
        total += level;
    }
    return twice(small) + calls;
}

int main(int argc, char **argv)
{
    struct Node first = { &last, 'x', HAPPY, 2, 64, 6, { 10, -20, 30 } };
    struct Node *none = 0;
    union Both both = { 0x12345678 };
    WORD grid[2][3] = { { 1, 2, 3 }, { -4, 5, 6 } };
    const char *text = "Hello, Amiga";
    char letter = 'A';
    float half = 0.5f;
    LONG sum = 0;

    for (WORD i = 0; i < 8; i++) {
        big[i] = i;
        sum += depth(&first, i) + grid[i & 1][2] + both.halves[1] + letter + (*(LONG *)&half == 0) + text[i];
    }
    return none || argc > 99 || argv == 0 ? 20 : sum == 1;
}
