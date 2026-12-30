"""Generate the expected results of expressions with the official xacro.

The official xacro evaluates an expression with Python, so lists, dicts and
sets behave there as Python's do. Robot Studio has an evaluator of its own
(src/core/xacro/pyeval.js), so the official xacro is the reference: this
script gives every expression below to xacro's own eval_text(), with
xacro's own global symbols, and writes what comes out as text, or the type
of the exception, to tests/fixtures/expr/expected.json.
tests/expr-golden.test.js evaluates the same expressions and compares.

An expression is written as it stands inside ${...}, so it has no brace
and no dollar sign. Several steps in one expression are a lambda that
returns a list of them: [a.append(1), a][1] is the list after the append.

Python itself changes: since 3.12 sum() keeps the rounding of a sum of
floats, a slice is a key, an int has is_integer(), and issubset() of what
is not a set stops as soon as nothing is missing. Expressions whose result
depends on that are in a list of their own, SINCE_312, and go to
tests/fixtures/expr/python312.json. An older Python leaves that file as it
is.

Python 3.14 changed sum() once more: an int among the floats is added with
its rounding kept too. Robot Studio follows 3.12, which continuous
integration checks with, so those sums are in a third list, IN_312_313, and
go to tests/fixtures/expr/python312-313.json, which only those two versions
write or check. Their ints fit in 32 bits, so that Windows, where the int a
sum adds at once is that short, agrees with Linux.

What depends on the version in another way has no place here: where
sorted() puts a nan.

Usage: python scripts/expr_golden.py            (writes the files)
       python scripts/expr_golden.py --check    (fails if one would change)
"""

from __future__ import annotations

import contextlib
import io
import json
import sys
import warnings
from pathlib import Path

import xacro

ROOT = Path(__file__).resolve().parent.parent
EXPECTED = ROOT / "tests" / "fixtures" / "expr" / "expected.json"
EXPECTED_312 = ROOT / "tests" / "fixtures" / "expr" / "python312.json"
EXPECTED_312_313 = ROOT / "tests" / "fixtures" / "expr" / "python312-313.json"

EXPRESSIONS = r"""
# --- list methods that change the list
(lambda a: [a.append(4), a][1])([1, 2, 3])
(lambda a: [a.append([5]), a][1])([])
(lambda a: [a.extend((4, 5)), a][1])([1])
(lambda a: [a.extend('ab'), a][1])([1])
(lambda a: [a.extend(dict(k=1)), a][1])([1])
(lambda a: [a.extend(python.range(3)), a][1])([])
(lambda a: [a.extend(python.set([7])), a][1])([])
(lambda a: [a.extend(a), a][1])([1, 2])
(lambda a: [a.insert(0, 9), a][1])([1, 2])
(lambda a: [a.insert(-1, 9), a][1])([1, 2])
(lambda a: [a.insert(100, 9), a][1])([1, 2])
(lambda a: [a.insert(-100, 9), a][1])([1, 2])
(lambda a: [a.insert(True, 9), a][1])([1, 2])
(lambda a: [a.pop(), a])([1, 2, 3])
(lambda a: [a.pop(0), a])([1, 2, 3])
(lambda a: [a.pop(-2), a])([1, 2, 3])
(lambda a: [a.pop(True), a])([1, 2, 3])
[1, 2, 3].pop(5)
[1, 2, 3].pop(-4)
[].pop()
[1].pop('a')
[1].pop(0.0)
[1].pop(0, 1)
(lambda a: [a.remove(2), a][1])([1, 2, 3, 2])
(lambda a: [a.remove(1.0), a][1])([1, 2])
(lambda a: [a.remove(True), a][1])([0, 1, 2])
[1].remove(5)
(lambda a: [a.clear(), a][1])([1, 2])
(lambda a: [a.reverse(), a][1])([1, 2, 3])
(lambda a: [a.sort(), a][1])([3, 1, 2])
(lambda a: [a.sort(reverse=True), a][1])([3, 1, 2])
(lambda a: [a.sort(key=len), a][1])(['ccc', 'a', 'bb', 'd'])
(lambda a: [a.sort(key=lambda s: -len(s)), a][1])(['ccc', 'a', 'bb', 'd'])
(lambda a: [a.sort(key=len, reverse=True), a][1])(['ccc', 'a', 'bb', 'd'])
(lambda a: [a.sort(key=lambda p: p[0]), a][1])([(2, 'x'), (1, 'y'), (2, 'a'), (1, 'b')])
[1, 'a'].sort()
[1].sort(len)
(lambda a: [a.copy() is a, a.copy() == a, a.copy()])([1, [2]])
(lambda a: (lambda b: [b[1].append(3), a][1])(a.copy()))([1, [2]])
[1, 2, 1].count(1)
[1, 2, 1].count(1.0)
[[1], [1]].count([1])
[1, 2, 3].index(2)
[1, 2, 3].index(2, 2)
[1, 2, 3].index(3, -1)
[1, 2, 3].index(1, 0, 0)
[1, 2, 3, 2].index(2, 2)
[1, 2, 3].index(2, -100, 100)
[].index(1)
[1].append(2)
[2, 1].sort()
[1].reverse()
[1].clear()
[1].extend([2])
[1].insert(0, 1)
[1].remove(1)
[].append()
[].append(1, 2)
[].nosuch()
[].extend(1)
[].insert(0)
[].insert('a', 1)
(lambda a: (lambda b: [b.append(1), a][1])(a))([])
(lambda a: (lambda b: [b.append(1), a][1])(list(a)))([])
(lambda a: [a[0].append(1), a][1])([[]] * 3)
(lambda a: [a.pop() for x in a])([1, 2, 3, 4])
(lambda a: [[a.append(x) for x in a if len(a) < 6], a][1])([1, 2])
(lambda a: [a.pop(0) for x in a])([1, 2, 3, 4, 5])
(lambda a: python.list(python.map(lambda x: a.pop(), a)))([1, 2, 3, 4])
(lambda a: python.list(python.filter(lambda x: [a.pop(), True][1], a)))([1, 2, 3, 4])
(1, 2).append(3)
(1, 2).index(2)
(1, 2, 1).count(1)
# --- dict methods
dict(a=1).get('a')
dict(a=1).get('b')
dict(a=1).get('b', 5)
dict(a=1).get()
dict(a=1).get([])
dict(a=1, b=2).keys()
dict(a=1, b=2).values()
dict(a=1, b=2).items()
dict().keys()
dict().values()
dict().items()
python.list(dict(a=1, b=2).keys())
python.list(dict(a=1, b=2).values())
python.list(dict(a=1, b=2).items())
python.len(dict(a=1).keys())
python.len(dict(a=1).items())
'a' in dict(a=1).keys()
1 in dict(a=1).values()
1.0 in dict(a=1).values()
('a', 1) in dict(a=1).items()
('a', 2) in dict(a=1).items()
'a' in dict(a=1).items()
python.sorted(dict(a=1, b=2).keys() & ['a', 'z'])
python.sorted(dict(a=1).keys() | ['b'])
python.sorted(dict(a=1, b=2).keys() - ['a'])
python.sorted(dict(a=1, b=2).keys() ^ ['a', 'c'])
python.sorted(dict(a=1).items() | [('b', 2)])
dict(a=1).values() & [1]
dict(a=1).keys() == dict(a=2).keys()
dict(a=1).keys() == python.set(['a'])
dict(a=1).keys() == ['a']
dict(a=1).items() == dict(a=1).items()
dict(a=1).values() == dict(a=1).values()
dict(a=1).keys() <= python.set(['a', 'b'])
dict(a=1).keys().isdisjoint(['b'])
dict(a=1).keys()[0]
python.bool(dict().keys())
(lambda d: (lambda k: [d.update(b=2), python.list(k)][1])(d.keys()))(dict(a=1))
(lambda d: (lambda v: [d.update(a=9), v][1])(d.values()))(dict(a=1))
(lambda d: [d.pop('a'), d])(dict(a=1, b=2))
(lambda d: [d.pop('z', 5), d])(dict(a=1))
dict(a=1).pop('z')
dict().pop()
(lambda d: [d.popitem(), d])(dict(a=1, b=2))
dict().popitem()
(lambda d: [d.setdefault('a', 5), d.setdefault('z'), d.setdefault('y', 3), d])(dict(a=1))
(lambda d: [d.update(dict(b=2)), d][1])(dict(a=1))
(lambda d: [d.update([('b', 2), ('a', 3)]), d][1])(dict(a=1))
(lambda d: [d.update(b=2, c=3), d][1])(dict(a=1))
(lambda d: [d.update(dict(b=2), b=3), d][1])(dict(a=1))
(lambda d: [d.update(), d][1])(dict(a=1))
(lambda d: [d.update(['ab']), d][1])(dict())
dict().update(1)
dict().update([1])
dict().update([(1, 2, 3)])
dict().update(dict(), dict())
(lambda d: [d.clear(), d][1])(dict(a=1))
(lambda d: [d.copy() is d, d.copy() == d, d.copy()])(dict(a=[1]))
dict.fromkeys('ab')
dict.fromkeys([1, 2], 0)
dict.fromkeys()
dict([(1, 'a'), (1.0, 'b'), (True, 'c')])
dict([(True, 'a'), (1, 'b')])
dict([(0, 'a'), (False, 'b'), (0.0, 'c'), (-0.0, 'd')])
dict(a=1) | dict(b=2)
dict(a=1, b=2) | dict(a=3)
dict(a=1) | [('b', 2)]
dict(a=1) == dict(a=1.0)
dict(a=1, b=2) == dict(b=2, a=1)
dict(a=1) == dict(a=2)
dict(a=1) != dict(b=1)
dict(a=1) < dict(b=2)
dict([((1, 2), 'x')])[(1, 2)]
dict([((1, 2), 'x')])[(1.0, 2)]
python.len(dict([(('a,sb',), 1), (('a', 'b'), 2)]))
python.len(dict([(('a', ('b',)), 1), ((('a',), 'b'), 2), (('a', 'b'), 3)]))
python.len(dict([('1', 1), (1, 2)]))
dict([([1], 2)])
dict([(dict(), 1)])
dict([(python.set(), 1)])
dict([(None, 1)])[None]
python.len(dict(a=1))
python.list(dict(a=1, b=2))
python.sorted(dict(b=1, a=2))
'a' in dict(a=1)
1 in dict(a=1)
dict(a=1)['a']
dict(a=1)['b']
dict(a=1)[['x']]
[k for k in dict(a=1, b=2)]
[(k, v) for k, v in dict(a=1, b=2).items()]
[k + python.str(v) for k, v in dict(a=1).items()]
python.list(python.reversed(dict(a=1, b=2)))
python.list(python.reversed(dict(a=1, b=2).keys()))
python.list(python.reversed(dict(a=1, b=2).items()))
python.dict(dict(a=1), b=2)
python.dict([('a', 1)], a=2)
python.dict(1)
python.dict(1, 2)
python.dict(['ab', 'cd'])
python.dict([['a', 1]])
python.dict([('a',)])
python.dict(python.zip('ab', [1, 2]))
python.dict((k, len(k)) for k in ['aa', 'b'])
(lambda d: [d.pop(k) for k in d])(dict(a=1, b=2))
(lambda d: [d.setdefault(k + 'x', 0) for k in d])(dict(a=1))
(lambda d: [d.update(a=v + 1) for k, v in d.items()] and d)(dict(a=1))
dict(a=1).nosuch()
python.str(dict(a=[1, (2,)], b=dict(c=None)))
# --- sets and frozensets
python.set()
python.set([1])
python.set([1, 1, 1])
python.frozenset([1])
python.frozenset()
python.set('aaa')
python.set(dict(a=1))
python.frozenset(python.set([5]))
python.set(python.frozenset([5]))
python.len(python.set([1, 1.0, True]))
python.len(python.set('hello'))
python.len(python.set(python.range(100)))
python.set([1, 2]) == python.set([2, 1])
python.set([1, 2]) != python.set([2, 1])
python.set([1]) == python.frozenset([1])
python.set([1]) == [1]
python.set([1]) == python.set([1.0])
python.set() == python.frozenset()
python.set([1]) < python.set([1, 2])
python.set([1, 2]) < python.set([1, 2])
python.set([1, 2]) <= python.set([1, 2])
python.set([1, 3]) <= python.set([1, 2])
python.set([1, 3]) < python.set([1, 2, 4])
python.set([1, 3]) > python.set([1, 2, 4])
python.set([1, 2]) > python.set([1])
python.set([1, 2]) >= python.frozenset([1, 2])
python.set([1]) < [1, 2]
python.set([1]) < 5
1 in python.set([1, 2])
1.0 in python.set([1, 2])
3 not in python.set([1, 2])
[1] in python.set([1, 2])
python.frozenset([1, 2]) in python.set([python.frozenset([2, 1])])
python.set([1, 2]) in python.set([python.frozenset([2, 1])])
python.set([3]) in python.set([python.frozenset([2, 1])])
python.set([1]) in [python.set([1])]
python.sorted(python.set([3, 1, 2]))
python.sorted(python.set('hello'))
python.sorted(python.set([3, 1, 2]), reverse=True)
python.sorted(python.set([(2, 'a'), (1, 'b')]))
python.min(python.set([3, 1, 2]))
python.max(python.set([3, 1, 2]))
python.max(python.set(['a', 'c', 'b']))
python.sum(python.set([1, 2, 3, 3]))
python.sum(python.set([5]), 0.5)
python.all(python.set([1, 2]))
python.all(python.set([0, 1]))
python.any(python.set([0]))
python.any(python.set([0, 3]))
python.bool(python.set())
python.bool(python.set([0]))
python.sorted(python.set([1, 2]) | python.set([2, 3]))
python.sorted(python.set([1, 2]) & python.set([2, 3]))
python.sorted(python.set([1, 2]) - python.set([2, 3]))
python.sorted(python.set([1, 2]) ^ python.set([2, 3]))
python.set([1, 2]) & python.set([2, 3])
python.set([1, 2]) - python.set([2])
python.set([1]) - python.set([1])
python.frozenset([1]) - python.set([1])
python.frozenset([1, 2]) & python.set([2])
python.type(python.frozenset([1]) | python.set([2]))
python.type(python.set([1]) | python.frozenset([2]))
python.set([1]) | [2]
python.set([1]) + python.set([2])
python.set([1]) * 2
python.sorted(python.set([1, 2]).union([3], (4, 5), 'a' * 0))
python.sorted(python.set([1, 2]).union())
python.sorted(python.set([1, 2, 3]).intersection([2, 3, 4], [3, 4]))
python.sorted(python.set([1, 2, 3]).difference([2], [3]))
python.sorted(python.set([1, 2, 3]).symmetric_difference([3, 4]))
python.set([1, 2, 3]).symmetric_difference()
python.set([1]).issubset([1, 2])
python.set([1, 3]).issubset([1, 2])
python.set([1, 2]).issuperset([1])
python.set([1, 2]).issuperset([3])
python.set([1, 2]).isdisjoint([3])
python.set([1, 2]).isdisjoint([2])
python.set([1, 2]).isdisjoint(5)
python.type(python.frozenset([1]).union([2]))
python.type(python.frozenset([1]).copy())
(lambda s: s.copy() is s)(python.frozenset([1]))
(lambda s: [s.copy() is s, s.copy() == s])(python.set([1]))
(lambda s: [s.add(1), s.add(1), s.add(1.0), python.len(s)][3])(python.set())
(lambda s: [s.add(1), s][1])(python.set())
(lambda s: [s.discard(5), s.remove(1), s][2])(python.set([1]))
python.set([1]).remove(5)
python.set([1]).add([1])
(lambda s: [s.pop(), s])(python.set([7]))
python.set().pop()
(lambda s: [s.clear(), s][1])(python.set([1, 2]))
(lambda s: [s.update([1, 2], [3]), python.sorted(s)][1])(python.set())
(lambda s: [s.update(), python.sorted(s)][1])(python.set([1]))
(lambda s: [s.intersection_update([2, 3]), python.sorted(s)][1])(python.set([1, 2, 3]))
(lambda s: [s.difference_update([2], [3]), python.sorted(s)][1])(python.set([1, 2, 3]))
(lambda s: [s.symmetric_difference_update([3, 4]), python.sorted(s)][1])(python.set([1, 2, 3]))
python.frozenset([1]).add(2)
python.frozenset([1]).update([2])
python.set([1]).nosuch()
python.len(python.set([python.frozenset([1]), python.frozenset([1])]))
python.dict([(python.frozenset([1, 2]), 'x')])[python.frozenset([2, 1])]
python.len(python.set([python.frozenset(['a,sb']), python.frozenset(['a', 'b'])]))
python.set([[1]])
python.set(5)
python.set([1], [2])
python.frozenset(1, 2)
python.tuple(python.set([5]))
python.list(python.set([5]))
[x * 2 for x in python.set([5])]
python.str(python.set([5]))
python.repr(python.frozenset(['a']))
python.str([python.set(), python.frozenset()])
python.list(python.set([1, 2]))
python.str(python.set([1, 2]))
[x for x in python.set([2, 1])]
python.tuple(python.frozenset([1, 2]))
python.set([1, 2]).pop()
python.min(python.set([3, 1]), key=lambda x: -x)
python.sum(python.set([0.5, 0.25]))
python.list(python.reversed(python.set([1])))
python.set([1, 2])[0]
# --- classes, type, isinstance, issubclass
python.type(1)
python.type(1.5)
python.type('a')
python.type(True)
python.type(None)
python.type([])
python.type(())
python.type(dict())
python.type(python.set())
python.type(python.frozenset())
python.type(python.range(1))
python.type(python.slice(1))
python.type(dict().keys())
python.type(dict().values())
python.type(dict().items())
python.type(python.len)
python.type(lambda: 0)
python.type(int)
python.type(python.type)
python.type(python.type(1))
python.type(math)
python.type(python)
python.type(xacro)
python.type(1) == int
python.type(1) is int
python.type(1.0) is float
python.type('a') is str
python.type([]) is list
python.type(()) is python.tuple
python.type(dict()) is dict
python.type(True) is bool
python.type(True) is int
python.type(1) == python.type(2)
python.type(1) == python.type(1.0)
python.type(1) != float
int is python.int
python.type(1)(5.7)
python.type('')(12)
python.type([])('ab')
python.type()
python.type(1, 2)
python.isinstance(1, int)
python.isinstance(1.0, int)
python.isinstance(True, int)
python.isinstance(1, bool)
python.isinstance('a', (int, str))
python.isinstance(1, (float, (str, int)))
python.isinstance(1, ())
python.isinstance([], list)
python.isinstance((), python.tuple)
python.isinstance(dict(), dict)
python.isinstance(None, python.type(None))
python.isinstance(python.set(), python.set)
python.isinstance(python.frozenset(), python.set)
python.isinstance(python.range(1), python.range)
python.isinstance(python.range(1), python.tuple)
python.isinstance(int, python.type)
python.isinstance(1, python.type)
python.isinstance(1, 1)
python.isinstance(1, [int])
python.isinstance(1)
python.issubclass(bool, int)
python.issubclass(int, bool)
python.issubclass(int, int)
python.issubclass(int, float)
python.issubclass(str, (list, str))
python.issubclass(1, int)
python.issubclass(int, 1)
str
int
float
bool
list
dict
map
python.tuple
python.set
python.frozenset
python.range
python.slice
python.type
python.filter
python.zip
python.enumerate
python.reversed
python.complex
len
min
max
round
python.sorted
python.abs
python.sum
python.all
python.any
python.divmod
python.isinstance
python.issubclass
python.ord
python.repr
python.hash
python.vars
math.floor
floor
pi
int()
int('12')
int(' 12 ')
int('1_000')
int('+7')
int('-7')
int('0x1f', 16)
int('1f', 16)
int('z', 36)
int('12', base=8)
int('0b101', 0)
int('0o17', 0)
int('017', 0)
int('0', 0)
int('12', 1)
int('12', 37)
int(12, 8)
int('1.5')
int('')
int('1__0')
int('_1')
int(1e30)
int(-0.5)
int(True)
int(None)
int([])
int(float('nan'))
int(float('inf'))
int('1' * 4300) == 10**4300 // 9
int('1' * 4301)
python.str(10**4299) == '1' + '0' * 4299
python.str(10**4300)
'%d' % 10**4300
python.len('%x' % 10**4300)
float()
float('1e3')
float(' 1.5 ')
float('inf')
float('-Infinity')
float('nan')
float('abc')
float('')
float([])
float(10**400)
float(True)
str()
str(None)
str(1.0)
str(str)
bool()
bool('')
bool([0])
bool(0.0)
bool(None)
bool(1, 2)
list()
list('ab')
list(1)
list(1, 2)
python.tuple()
python.tuple([1])
python.tuple('ab')
python.tuple(1)
python.list(python.map(str.upper, ['a', 'b']))
python.list(python.map(str.strip, [' a ', 'b ']))
str.join('-', ['a', 'b'])
str.upper('abc')
str.upper(1)
str.upper()
str.nosuch
list.index([1, 2], 2)
list.append
dict.get(dict(a=1), 'a')
dict.get(dict(a=1), 'b', 0)
int.bit_length(255)
float.is_integer(2.0)
(5).bit_length()
(255).bit_length()
(-1).bit_length()
(0).bit_length()
(2**100).bit_length()
True.bit_length()
(2.0).is_integer()
(2.5).is_integer()
(1).real
(1).imag
(1.5).real
(1.5).imag
(1).numerator
(1).denominator
(1).conjugate()
(1.5).conjugate()
True.real
(1).nosuch
(1.5).nosuch
None.x
nosuch
python.nosuch
math.nosuch
xacro.nosuch
# --- slices
python.slice(3)
python.slice(1, 3)
python.slice(1, 10, 2)
python.slice(None)
python.slice('a', [1], 2.5)
python.slice(1, 10, 2).start
python.slice(1, 10, 2).stop
python.slice(1, 10, 2).step
python.slice(3).start
python.slice()
python.slice(1, 2, 3, 4)
python.slice(1, 2) == python.slice(1, 2)
python.slice(1, 2) == python.slice(1, 3)
python.slice(1, 2) == (1, 2, None)
[0, 1, 2, 3, 4][python.slice(1, None)]
[0, 1, 2, 3, 4][python.slice(None, None, 2)]
'hello'[python.slice(None, None, -1)]
(1, 2, 3)[python.slice(0, 2)]
python.range(10)[python.slice(2, 8, 2)]
[1, 2, 3][python.slice('a')]
'abcdef'[::2]
'abcdef'[::-1]
'abcdef'[-2:]
'abcdef'[:-2]
'abcdef'[10:]
'abcdef'[-10:2]
'abcdef'[4:1:-1]
'abcdef'[1:4:-1]
'abcdef'[::0]
'abcdef'[1.0:]
'abcdef'[True:]
'abcdef'[None:None]
'abcdef'[10**30:]
'abcdef'[:10**30]
'abcdef'[-10**30:]
'abcdef'[::10**30]
'abcdef'[::-10**30]
'abcdef'[5::-2]
'abcdef'[:1:-2]
'abcdef'[-1:-7:-3]
[0, 1, 2, 3, 4, 5][1:5:2]
[0, 1, 2, 3, 4, 5][::-2]
[0, 1, 2, 3, 4, 5][10:]
[0, 1, 2, 3, 4, 5][:]
(0, 1, 2, 3)[1:3]
(0, 1, 2, 3)[::-1]
(lambda a: a[:] is a)([1])
(lambda a: a[:] is a)((1,))
python.range(10)[::3]
python.range(10)[::-1]
python.range(10)[2:5]
python.range(10)[5:2]
python.range(0)[:5]
python.range(5)[1:3][0]
python.range(1, 10, 2)[1:4]
python.range(10, 0, -3)[::-1]
python.range(10)[::2][::2]
python.list(python.range(10)[2:5])
python.range(10)[-3:]
python.range(10)[100:]
'abc'[1]
'abc'[-1]
'abc'[3]
'abc'[-4]
'abc'[10**30]
'abc'['a']
'abc'[1.0]
'abc'[True]
(1, 2)[0]
[1, 2][-1]
[1, 2][2]
[1, 2][None]
python.range(5)[2]
python.range(5)[-1]
python.range(5)[5]
python.range(2, 20, 3)[4]
(5)[0]
None[0]
python.len('\U0001f600x')
'\U0001f600x'[1]
'\U0001f600x'[0] == '\U0001f600'
'\U0001f600x'[::-1] == 'x\U0001f600'
'a\U0001f600b\U0001f601c'[1:4] == '\U0001f600b\U0001f601'
'a\U0001f600b'.find('b')
'a\U0001f600b'.index('b')
python.len(python.list('a\U0001f600b'))
# --- ranges
python.range(3) == python.range(0, 3)
python.range(0) == python.range(5, 5)
python.range(0, 3, 2) == python.range(0, 4, 2)
python.range(3) == python.range(4)
python.range(3) == [0, 1, 2]
python.range(1, 2) == python.range(1, 2, 5)
python.range(3) + python.range(2)
python.range(3) * 2
python.range(3) < python.range(4)
2 in python.range(3)
3 in python.range(3)
2.0 in python.range(3)
'a' in python.range(3)
python.len(python.range(10**6))
python.len(python.range(0, 10, 3))
python.len(python.range(10, 0, -3))
python.len(python.range(5, 0))
python.range(3).start
python.range(3).stop
python.range(3).step
python.range(1, 10, 3).index(4)
python.range(1, 10, 3).count(4)
python.range(1, 10, 3).index(5)
python.str(python.range(3))
python.repr(python.range(1, 5, 2))
python.bool(python.range(0))
python.bool(python.range(1))
python.list(python.reversed(python.range(3)))
python.sum(python.range(101))
python.range()
python.range(1, 2, 3, 4)
python.range(1.5)
python.range('a')
python.range(1, 5, 0)
python.range(True, 3)
python.max(python.range(5))
python.sorted(python.range(3), reverse=True)
python.tuple(python.range(3))
python.dict([(python.range(3), 'r')])[python.range(0, 3)]
# --- numbers
2**53 + 1 == 2.0**53
2**53 + 1 > 2.0**53
2**53 == 2.0**53
10**400 > 1e308
10**400 > float('inf')
-10**400 < float('-inf')
10**400 == float('inf')
1 < float('nan')
float('nan') == float('nan')
float('nan') != float('nan')
1 == 1.0
0.1 + 0.2 == 0.3
3 < 3.5
3.5 > 3
-3 < -2.5
10**400 / 10**399
10**400 / 3
1 / 10**400
10**400 // 10**399
10**400 % 7
(10**400 + 1) / 10**400
10**30 / 10**10
7 / 2
-7 / 2
1 / 3
2**62 / 2**61
(2**53 + 1) / 1
(2**64 + 1) / 3
10**23 / 10
1 / 0
1.0 / 0
1 // 0
1 % 0
1.5 % 0
-7 // 2
-7 % 2
7 // -2
7 % -2
-7.5 // 2
-7.5 % 2
7.5 // -2
7.5 % -2
5.0 % 5
-5.0 % 5
5 % -5.0
1e308 % 3
python.divmod(17, 5)
python.divmod(-7, 2)
python.divmod(7.5, 2)
python.divmod(-7, 2.0)
python.divmod(7, 0)
python.divmod(7.0, 0)
python.divmod('a', 1)
2 ** -1
0 ** -1
0.0 ** -1
0 ** 0
(-8) ** 2
(-8) ** 3
2 ** 0.5
(-2) ** 2.0
(-1) ** 0.5
10 ** 400 * 1.0
1e308 * 10
2.0 ** 10000
2 ** 10000 > 10 ** 3000
(-2) ** 3 ** 2
2 ** 3 ** 2
-2 ** 2
1 << 100
1 << -1
1 << 0
-1 >> 1000
1 >> 10**30
1 >> -1
5 >> 1
-5 >> 1
~5
~-1
~True
5 & 3
5 | 3
5 ^ 3
-5 & 3
-5 | 3
-5 ^ 3
5 & 3.0
True + True
True & False
True | False
True ^ True
True & 1
False | 2
-True
+True
1.5 << 1
round(2.5)
round(3.5)
round(-2.5)
round(-0.5)
round(0.5)
round(2.675, 2)
round(1234, -2)
round(1250, -2)
round(1350, -2)
round(-1250, -2)
round(1.5, None)
round(1.25, 1)
round(1e300, -299)
round(123.456, -1)
round(123.456, 0)
round(5, 2)
round(5, -1)
round(15, -1)
round(25, -1)
round(10**30, -29)
round(True)
round(1e20)
round(float('inf'))
round(float('nan'))
round(float('inf'), 2)
round('a')
round(1.5, 1.5)
round()
abs(-0.0)
python.abs(-5)
python.abs(-5.5)
python.abs(True)
python.abs('a')
0.1 + 0.2
1e16 + 1
float('1e-320')
5e-324
1e22
1e16
123456789012345680.0
1e15
0.0001
0.00001
-0.0
1.0
100.0
1e100
1.7976931348623157e308
2.5e-5
3.0e10
12345678901234567890
0x1f
0o17
0b101
1_000_000
1_0.5_0
.5
5.
1e3
1E3
1e-3
python.hash(42)
python.hash(0)
python.hash(-1)
python.hash(-2)
python.hash(True)
python.hash(False)
python.hash(2**61 - 1)
python.hash(2**61)
python.hash(2**61 + 5)
python.hash(-(2**61))
python.hash(10**30)
python.hash(-10**30)
python.hash(2.0)
python.hash(0.5)
python.hash(1.5)
python.hash(-0.5)
python.hash(0.1)
python.hash(1e100)
python.hash(2.0**61)
python.hash(1e-300)
python.hash(5e-324)
python.hash(float('inf'))
python.hash(float('-inf'))
python.hash(0.0)
python.hash(-0.0)
python.hash(1.0) == python.hash(1)
python.hash(())
python.hash((1,))
python.hash((1, 2, 3))
python.hash((1, (2, 3)))
python.hash((1.5, True, -1))
python.hash((0,) * 10)
python.hash([1])
python.hash(dict())
python.hash(python.set())
python.hash((1, [2]))
python.hash()
math.floor(2.5)
math.ceil(2.5)
math.trunc(-2.5)
math.floor(10**400)
math.sqrt(4)
math.sqrt(-1)
math.log(0)
math.log(-1)
math.log(8, 2)
math.log(10**400) > 921
math.log2(2**2000)
math.log10(10**400)
math.exp(1000)
math.pow(2, 0.5)
math.pow(-8, 1/3)
math.pow(0, -1)
math.fmod(7, 3)
math.fmod(-7, 3)
math.fmod(7, 0)
math.hypot(3, 4)
math.atan2(1, 1)
math.copysign(1, -0.0)
math.isnan(float('nan'))
math.isinf(-float('inf'))
math.isfinite(1e308)
math.isclose(1, 1 + 1e-10)
math.isclose(1, 1.1, rel_tol=0.2)
math.isclose(1, 1.1, abs_tol=0.2)
math.isclose(1, 2, foo=1)
math.factorial(0)
math.factorial(20)
math.factorial(-1)
math.factorial(2.0)
math.gcd(12, 18)
math.gcd(0, 0)
math.gcd(-12, 18)
math.gcd()
math.degrees(pi)
math.radians(180)
sin(0)
cos(0)
math.floor('a')
# --- text
'\uffff' < '\U00010000'
'\ue000' < '\U00010000'
'a\uffff' < 'a\U00010000'
'\U00010000' < '\U00010001'
'\U00010000a' < '\U00010000b'
python.sorted(['\U00010000', '\uffff', 'a']) == ['a', '\uffff', '\U00010000']
python.max('a\U0001f600\uffff') == '\U0001f600'
'a' < 'b'
'a' < 'B'
'abc' < 'abd'
'ab' < 'abc'
'' < 'a'
'a' * 3
3 * 'ab'
'a' * 0
'a' * -1
'a' * True
'a' * 1.5
'a' * 'b'
'a' + 1
'a' 'b'
'%s-%s' % ('a', 1)
'%5.2f|' % 3.14159
'abc'.upper() + 'ABC'.lower()
'a,b'.split(',')
'-'.join(['a', 'b'])
'-'.join(('a', 1))
'-'.join(python.set(['a']))
'-'.join(dict(a=1, b=2))
'-'.join(x for x in 'abc')
'abc'.strip('ac')
'\U0001f600a\U0001f600'.strip('\U0001f600')
'xxhixx'.strip('x')
'a b'.title()
'%s' % python.set([1])
'%r' % 'a'
python.len('abc')
python.ord('a')
python.ord('ab')
python.ord('\U0001f600')
python.ord(1)
python.repr('a')
python.repr("it's")
python.repr('\n')
python.repr(1.0)
python.repr([1, 'a'])
python.len(5)
python.len(python.len)
python.len()
# --- comparisons and membership
1 < 2 < 3
1 < 2 > 1
1 < 3 < 2
1 == 1.0 == True
[1, 2] < [1, 3]
[1, 2] < [1, 2]
[1, 2] <= [1, 2]
(1, 2) < (1, 2, 0)
[1, 2, 3] > [1, 2]
[] < [1]
[1] < (1,)
[1] == (1,)
'a' < 1
None < None
None == None
None != 0
[1, 'a'] < [1, 2]
[1, 'a'] < [2, 1]
[[1, 2]] < [[1, 3]]
(1, 'a') < (1, 'b')
(1, None) == (1, None)
[1, [2, [3]]] == [1, [2, [3]]]
[1, [2, [3]]] == [1, [2, [4]]]
1 == '1'
1 != '1'
[] == ()
dict() == []
True == 1
True is True
None is None
1 is None
None is not None
[] is []
(lambda a: a is a)([])
'' in 'abc'
'bc' in 'abc'
'x' not in 'abc'
1 in 'abc'
1 in 5
[1] in [[1]]
1.0 in [1]
None in [None]
'a' in ['a', 'b']
'a' in ('a',)
1 in [1, 2] in [[1, 2]]
1 in dict([(1, 2)])
(1, 2) in [(1, 2)]
(1, 2) in [[1, 2]]
1 < 2 == 2
1 if 0 else 2 if 0 else 3
(1 or 2) and (0 or 3)
0 or [] or 'x'
1 and [] and 'x'
not []
not 'a'
not not 1
# --- printing
[1, 'a', 1.5, None, True, (1,), [], (), dict()]
(1,)
()
((1, 2), [3])
[[]]
dict(a=dict(b=[1]))
(lambda a: [a.append(a), a][1])([])
(lambda d: [d.update(me=d), d][1])(dict())
(lambda a: [a.append((a,)), a][1])([])
(lambda a: [a.append(dict(k=a)), a][1])([1])
(lambda a: [a.append(a), a == a][1])([])
python.str([python.len, int, None])
python.str((python.range(2), python.slice(1)))
# --- map, filter, zip, enumerate, reversed, sorted, min, max, sum
python.list(python.filter(lambda n: n % 2, [1, 2, 3, 4]))
python.list(python.filter(None, [0, 1, '', 'a', None, [], [0]]))
python.list(python.filter(str.isdigit, ['1', 'a', '22']))
python.list(python.filter(lambda c: c != 'a', 'banana'))
python.list(python.filter(len, dict(a=1, bb=2)))
python.filter(None)
python.list(python.filter(1, [1]))
python.list(python.filter(None, 5))
python.list(python.map(lambda a, b: a + b, [1, 2], [10, 20, 30]))
python.list(python.map(python.max, [1, 5], [3, 2]))
python.list(python.map(len, ['a', 'bb']))
python.list(python.map(str, [1, 2.5, None]))
python.list(python.map(lambda x: x * 2, 'ab'))
python.list(python.map(lambda x: x, dict(a=1)))
python.list(map(int, ['1', '2']))
python.map(len)
python.list(python.map(1, [1]))
python.list(python.map(len, 5))
python.list(python.zip())
python.list(python.zip('ab', [1, 2, 3]))
python.list(python.zip('ab'))
python.list(python.zip([1, 2], [3, 4], [5, 6]))
python.list(python.zip([1], 5))
python.dict(python.zip(['a', 'b'], python.range(2)))
python.list(python.enumerate('ab'))
python.list(python.enumerate('ab', 1))
python.list(python.enumerate(['a'], start=5))
python.list(python.enumerate('ab', start=-1))
python.list(python.enumerate(5))
python.list(python.enumerate('a', 'b'))
python.list(python.reversed('abc'))
''.join(python.reversed('abc'))
python.list(python.reversed([1, 2, 3]))
python.list(python.reversed((1, 2)))
python.reversed(5)
python.sorted([3, 1, 2])
python.sorted([3, 1, 2], reverse=True)
python.sorted([3, 1, 2], reverse=1)
python.sorted(['b', 'A', 'c'])
python.sorted(['b', 'A', 'c'], key=str.lower)
python.sorted(['bb', 'a', 'ccc'], key=len)
python.sorted([(1, 'b'), (1, 'a'), (0, 'z')])
python.sorted([(1, 'b'), (1, 'a'), (0, 'z')], key=lambda p: p[0])
python.sorted([(1, 'b'), (1, 'a'), (0, 'z')], key=lambda p: p[0], reverse=True)
python.sorted('hello')
python.sorted(dict(b=1, a=2).items())
python.sorted([1, 2.5, True, 0])
python.sorted([[2], [1, 5], []])
python.sorted([1, 'a'])
python.sorted()
python.sorted([1], [2])
python.sorted([1], foo=1)
python.sorted(5)
sorted([2, 1])
python.min(3, 1, 2)
python.min([3, 1, 2])
python.max('b', 'a')
python.max([1, 2], [1, 3])
python.max((1, 2), key=lambda x: -x)
python.min(['bb', 'a'], key=len)
python.max(['bb', 'a', 'cc'], key=len)
python.min(['bb', 'aa'], key=len)
python.max([], default=None)
python.max([], default=5)
python.min([3], default=5)
python.max([])
python.max()
python.max(1)
python.max([1, 'a'])
python.max(1, 2, default=3)
python.max(1, 2, foo=3)
python.min(1, 2.0)
python.min(2.0, 2)
python.max(1, True)
python.max(True, 1)
python.min(dict(b=1, a=2))
max(1, 2)
min([4, 5])
python.sum([1, 2], 10)
python.sum([[1], [2]], [])
python.sum([(1,), (2,)], ())
python.sum(['a'], '')
python.sum([1.5, 2])
python.sum([])
python.sum([1], start=5)
python.sum(5)
python.sum([1, 'a'])
python.sum(x * x for x in python.range(4))
python.sum(dict([(1, 'a'), (2, 'b')]))
python.all([])
python.all([1, 0])
python.all(x > 0 for x in [1, 2])
python.any([])
python.any([0, ''])
python.any(x > 1 for x in [1, 2])
python.all(5)
python.all('ab')
# --- comprehensions and lambdas
[y for x in [[1, 2], [3]] for y in x]
[x for x in python.range(5) if x % 2 if x > 1]
[(a, b) for a, (b, c) in [(1, (2, 3))]]
[a for a, b in [(1, 2, 3)]]
[a for a, b in [1]]
[a + b for a, b in ['xy', 'zw']]
[[x for x in python.range(2)], x]
[x for x in python.range(3)][-1]
python.list(x for x in 'ab')
[(x, y) for x in python.range(2) for y in python.range(x + 1)]
[f(2) for f in [lambda v: v + 1, lambda v: v * 3]]
[f() for f in [lambda: i for i in python.range(3)]]
(lambda x, y=2: x + y)(1)
(lambda x, y=2: x + y)(1, y=5)
(lambda x, y=2: x + y)(y=1, x=3)
(lambda: 5)()
(lambda x: x)()
(lambda x: x)(1, 2)
(lambda x: x)(y=1)
(lambda x: x)(1, x=2)
(lambda f: f(f, 5))(lambda f, n: 1 if n == 0 else n * f(f, n - 1))
(lambda a=[]: [a.append(1), a][1])()
(lambda *a: a)(1)
[x for x in 5]
[x for x in None]
# --- the dicts and lists that xacro makes of YAML data
xacro.dotify(dict(a=1)).a
xacro.dotify(dict(a=1))['a']
xacro.dotify(dict(a=dict(b=dict(c=5)))).a.b.c
xacro.dotify(dict(a=dict(b=1)))['a'].b
xacro.dotify(dict(a=dict(b=1))).a['b']
xacro.dotify(dict(a=dict(b=1))).get('a')
xacro.dotify(dict(a=dict(b=1))).get('a').b
xacro.dotify(dict(a=dict(b=1))).get('z', 3)
xacro.dotify(dict(a=1)).nosuch
xacro.dotify(dict(a=1))['nosuch']
xacro.dotify(dict(a=1))[5]
xacro.dotify(dict(a=1))[[1]]
xacro.dotify(dict(a=None)).a
python.type(xacro.dotify(dict(items=1)).items)
xacro.dotify(dict(items=1))['items']
python.type(xacro.dotify(dict(keys=1)).keys())
xacro.dotify(dict(get=1)).get('get')
python.type(xacro.dotify(dict()))
python.type(xacro.dotify(dict(a=[1])).a)
python.type(xacro.dotify(dict(a=dict())).a)
python.type(xacro.dotify(dict(a=dict(b=dict()))).a.b)
python.type(xacro.dotify(dict(a=1)).a)
python.isinstance(xacro.dotify(dict()), dict)
python.isinstance(xacro.dotify(dict(a=[1])).a, list)
python.isinstance(dict(), python.type(xacro.dotify(dict())))
xacro.dotify(dict(a=1)) == dict(a=1)
python.str(xacro.dotify(dict(a=[1, dict(b=2)])))
python.repr(xacro.dotify(dict(a=[1, dict(b=2)])).a)
python.len(xacro.dotify(dict(a=1, b=2)))
python.list(xacro.dotify(dict(a=1, b=2)))
'a' in xacro.dotify(dict(a=1))
[k for k in xacro.dotify(dict(a=1, b=2))]
python.sorted(xacro.dotify(dict(b=1, a=2)).keys())
(lambda d: [d.a.append(4), d.a][1])(xacro.dotify(dict(a=[1, 2, 3])))
(lambda d: [d.a.update(x=1), d.a][1])(xacro.dotify(dict(a=dict())))
(lambda d: [d['a'].append(4), d['a']][1])(xacro.dotify(dict(a=[1])))
(lambda d: [d.get('a').append(4), d.a][1])(xacro.dotify(dict(a=[1])))
(lambda d: [d.update(b=2), d.b][1])(xacro.dotify(dict(a=1)))
(lambda d: [d.pop('a'), d])(xacro.dotify(dict(a=1, b=2)))
(lambda d: [d.setdefault('n', dict(x=1)), d.n.x])(xacro.dotify(dict()))
xacro.dotify(dict(a=[dict(b=1)])).a[0].b
xacro.dotify(dict(a=[dict(b=1)])).a[-1].b
[x.b for x in xacro.dotify(dict(a=[dict(b=1), dict(b=2)])).a]
python.list(python.map(lambda x: x.b, xacro.dotify(dict(a=[dict(b=1), dict(b=2)])).a))
python.list(python.filter(lambda x: x.b > 1, xacro.dotify(dict(a=[dict(b=1), dict(b=2)])).a))
xacro.dotify(dict(a=[dict(b=1)])).a.pop().b
python.type(xacro.dotify(dict(a=[dict(b=1)])).a.pop())
python.type(xacro.dotify(dict(a=[[1]])).a[0])
python.type(xacro.dotify(dict(a=[1, 2, 3])).a[0:2])
xacro.dotify(dict(a=[dict(b=1), dict(b=2)])).a[1:][0].b
python.type(xacro.dotify(dict(a=[1])).a + [2])
python.type(xacro.dotify(dict(a=[1])).a * 2)
python.type(xacro.dotify(dict(a=[1])).a.copy())
python.type(python.list(xacro.dotify(dict(a=[dict()])).a)[0])
python.type(python.sorted(xacro.dotify(dict(a=[[2], [1]])).a)[0])
python.type(python.tuple(xacro.dotify(dict(a=[dict()])).a)[0])
python.type(python.list(python.reversed(xacro.dotify(dict(a=[dict()])).a))[0])
python.type(python.list(python.zip(xacro.dotify(dict(a=[dict()])).a))[0][0])
python.type(python.list(python.enumerate(xacro.dotify(dict(a=[dict()])).a))[0][1])
python.type(python.max(xacro.dotify(dict(a=[[1], [2]])).a))
python.type([x for x in xacro.dotify(dict(a=[[1]])).a][0])
(lambda a: [a.append(5), a][1])(xacro.dotify(dict(a=[1])).a)
(lambda a: [a.sort(), a][1])(xacro.dotify(dict(a=[3, 1, 2])).a)
xacro.dotify(dict(a=[dict()])).a.index(dict())
xacro.dotify(dict(a=[1, 2])).a == [1, 2]
python.len(xacro.dotify(dict(a=[1, 2])).a)
2 in xacro.dotify(dict(a=[1, 2])).a
xacro.dotify(dict(a=1), b=2).b
xacro.dotify([('a', 1)]).a
xacro.dotify(1)
xacro.dotify()
xacro.dotify(dict(a=dict(b=1))).a == dict(b=1)
(lambda d: d.a is d.a)(xacro.dotify(dict(a=dict(b=1))))
python.type(xacro.dotify(dict(a=dict())).copy())
python.type(xacro.dotify(dict()) | dict())
python.type(python.dict(xacro.dotify(dict())))
python.list(xacro.dotify(dict(a=dict(b=1))).values())[0].b
python.type([v for k, v in xacro.dotify(dict(a=dict(b=1))).items()][0])
xacro.dotify(dict(a=dict(b=[dict(c=7)]))).a.b[0].c
xacro.dotify
python.type(xacro.dotify) is python.type
python.type(dotify(dict(a=dict(b=1))).a)
# --- xacro.tokenize
xacro.tokenize('a b;c,d')
xacro.tokenize('a, b;c  d')
xacro.tokenize('1,,2', ',', False)
xacro.tokenize('a,b', sep=',')
xacro.tokenize('a,,b', skip_empty=False)
xacro.tokenize('a.b', '.')
xacro.tokenize('')
xacro.tokenize('', ',', False)
# --- which of two equal items a set keeps
python.str(python.set([1]) & python.set([True]))
python.str(python.set([1, 2]) & python.set([True]))
python.str(python.set([1]) & python.set([True, 2]))
python.str(python.set([1]).intersection([True]))
python.str(python.set([1]).intersection([True, 1.0]))
python.str(python.set([1]).intersection(python.set([True]), [1.0]))
python.str(python.set([1]).intersection())
python.str(python.set([1]) | python.set([True]))
python.str(python.set([1]).union([True]))
python.str(python.set([1.0]) - python.set([2]))
python.str(python.set([1, 2]) ^ python.set([True, 3.0, 2.0]))
python.str(dict([(1, 'a')]).keys() & [True])
python.str(dict([(1, 'a')]).keys() & python.set([True]))
python.str(dict([(1, 'a')]).keys() & python.frozenset([True]))
python.str(python.set([True]) & dict([(1, 'a')]).keys())
python.str(python.set([True, 5]) & dict([(1, 'a')]).keys())
python.str([True] & dict([(1, 'a')]).keys())
python.str(dict([(1, 'a')]).keys() & dict([(True, 'b')]).keys())
python.str(dict([(1, 'a'), (2, 'b')]).keys() & dict([(True, 'b')]).keys())
python.str(dict([(1, 'a')]).keys() & dict([(True, 'b'), (2, 'c')]).keys())
python.str(dict([(1, 'a')]).keys() | [True])
python.str([True] | dict([(1, 'a')]).keys())
python.str(dict([(1, 'a')]).keys() - [2])
python.str([True, 2] - dict([(2, 'a')]).keys())
python.type(python.frozenset([1]) | dict(a=1).keys())
python.type(python.frozenset([1]) & dict(a=1).keys())
python.type(python.frozenset([1]) - dict(a=1).keys())
python.type(python.frozenset([1]) ^ dict(a=1).keys())
python.type(dict(a=1).keys() & python.frozenset([1]))
dict(a=[1]).items() & [('b', 2)]
dict(a=[1]).items() & [('a', [1])]
python.str(dict(a=1).items() & [('a', 1.0)])
python.str(dict(a=1).items() & python.set([('a', True)]))
dict(a=1).items() & 5
dict(a=[1]).items() | [1]
dict(a=[1]).items() - [1]
([], 1) in dict(a=1).items()
('a', [1]) in dict(a=[1]).items()
('a', 1, 2) in dict(a=1).items()
['a', 1] in dict(a=1).items()
[1] in dict(a=1).keys()
[1] in dict(a=1)
[1] in dict(a=[1]).values()
dict(a=1).keys().isdisjoint([[1]])
dict(a=1).items().isdisjoint([('a', 1)])
dict(a=1).items().isdisjoint([('a', 2)])
dict(a=1).values().isdisjoint([1])
python.set([1]).isdisjoint([[1]])
python.set([1]).isdisjoint([python.set()])
python.set() in python.set([1])
(lambda z: z.intersection() is z)(python.frozenset([1]))
(lambda z: z.union() is z)(python.frozenset([1]))
(lambda z: z.copy() is z)(python.frozenset([1]))
# --- numbers where a float runs out
python.divmod(1.0, float('nan'))
python.divmod(float('inf'), -1)
float('inf') % -2
float('inf') // 2
float('nan') // 1
float('nan') % 1
5 % float('inf')
-5 % float('inf')
5 // float('inf')
-5 // float('inf')
5.5 % float('-inf')
-0.0 // 255
0.0 // -255
-0.0 % 5
0.0 % -5
5e-324 // 2
-5e-324 // 2
1e308 // 1e-308
12 / 10**22
1 / 10**320
7 / 10**323
1 / 10**324
(10**320 + 1) / 10**12
(2**53 + 1) / 2**1100
(2**1074 + 1) / 2**2148
3 / 2**1075
10**330 / 3
-(10**330) / 3
10**330 / 10**22
(1,) * -(2**65)
'a' * -(2**65)
[1] * -(2**63)
[1] * (-(2**63) - 1)
[1] * 2**63
math.hypot(1.5, 2.5, 3.5)
math.hypot(0.1, 0.2)
math.hypot(1e-320, 1e-320)
math.hypot(1e308, 1e308)
math.hypot()
math.hypot(-5)
math.hypot(float('nan'), float('inf'))
math.hypot(float('nan'), 1)
math.hypot(1, 'a')
math.hypot(2**1100, 1)
# --- text that int() and float() read as a number
float('1_0.5')
float('1e1_0')
float('1_e5')
float('1._5')
float('_1')
float('1_')
float('1__0')
float(' 1_0 ')
float('\xa01.5\u2003')
float('\x1c5')
float('5\x1f')
float('\ufeff5')
float('\x855')
float('\uff11.\uff15')
float('\u0663.\u0661\u0664')
float('1\uff12')
float('\uff11\uff12x')
float('+nan')
float('-NaN')
float('INF')
float('1.5\x00')
float('.')
float('1e')
float('1e+')
float('-0')
int('\x855')
int('\xa05')
int('5\u2003')
int('\x1c5')
int('\ufeff5')
int('\uff11\uff12')
int('\u0661\u0662')
int('1\uff12')
int('\uff11_\uff12')
int('\uff11\uff12', 16)
int('\x0b5\x0c')
int('0_0')
int('+0_7')
int('1,000')
int('- 5')
# --- xacro.tokenize: the separators are a set of characters of a regular expression
xacro.tokenize(None)
xacro.tokenize(5)
xacro.tokenize('a1b22c', '0-9')
xacro.tokenize('abc', '^b')
xacro.tokenize('a]b^c', '^]')
xacro.tokenize('a]b,c', ']')
xacro.tokenize('a]b,c', '],')
xacro.tokenize('a,b', 5)
xacro.tokenize('a-b c', ' -')
xacro.tokenize('a+b-c', '+--')
xacro.tokenize('a*b', '*')
xacro.tokenize('a[b', '[')
xacro.tokenize('a(b|c)d', '(|)')
xacro.tokenize('a\nb')
xacro.tokenize('a\tb', '\t')
xacro.tokenize(s='a b')
xacro.tokenize('a b', skip_empty=False, sep=' ')
xacro.tokenize()
xacro.tokenize('a', ',', True, 1)
xacro.tokenize('a', nosuch=1)
xacro.tokenize('\U0001f600a\U0001f601b', '\U0001f601')
# --- nan, which is not equal to itself
nan == nan
nan != nan
math.nan == nan
nan < 1
[nan] == [1]
[1] == [nan]
1 in [nan]
nan in [1.0]
nan in 'nan'
[nan].count(1)
[1, nan].index(1)
python.max(nan, 1)
python.max(1, nan)
python.min([nan, 1])
python.min([1, nan])
python.sum([nan, 1])
python.str([nan, -nan, inf, -inf])
python.bool(nan)
math.isnan(nan - nan)
inf - inf
inf * 0
nan ** 0
1 ** nan
python.round(nan, 2)
python.int(inf)
python.min(python.set([python.frozenset([1]), python.frozenset([1, 2])]))
python.sorted(python.max(python.set([python.frozenset([1]), python.frozenset([1, 2])])))
python.max(python.set([1.5, 3.0, -2]))
python.min(python.set(['b', 'a']))
# --- powers where a float runs out
math.pow(1, nan)
math.pow(nan, 0)
math.pow(-1, inf)
math.pow(-1, -inf)
math.pow(-8, 0.5)
math.pow(10, 400)
math.pow(inf, -3)
math.pow(-inf, -3)
math.pow(-inf, 3)
math.pow(-inf, 2)
math.pow(-inf, 0)
math.pow(0.5, inf)
math.pow(0.5, -inf)
math.pow(2, inf)
math.pow(2, -inf)
math.pow(-0.0, 3)
math.pow(-0.0, 2)
math.pow(-0.0, -3)
math.pow(nan, nan)
math.pow(inf, nan)
math.pow(1e-200, 2)
math.pow(-2, 3)
math.pow(2, 'a')
nan ** 1
(-1) ** inf
(-1.0) ** -inf
0.5 ** inf
0.5 ** -inf
2 ** inf
2 ** -inf
(-2) ** inf
(-0.5) ** -inf
inf ** -3
inf ** 3
(-inf) ** -3
(-inf) ** -2
(-inf) ** 3
(-inf) ** 2
(-inf) ** 0.5
inf ** 0
(-0.0) ** 3
(-0.0) ** 2
(-0.0) ** 0.5
0.0 ** 0.5
(-2.0) ** 3
(-2.0) ** 2
(-1.0) ** 1e300
(-1.0) ** 3
(-0.0) ** -2
0.0 ** nan
nan ** nan
inf ** nan
1e-200 ** 2
1e200 ** 2
(-1e200) ** 3
(-1e200) ** 2
2 ** -1074
2 ** -1075
(-2) ** -3
(-2) ** -2
10 ** -400
(-10) ** -401
(2**70) ** -1.0
True ** -1
0 ** -0.0
# --- sets inside a list or tuple that is compared: two sets can be neither before nor after
(python.frozenset('ab'), 1e10) >= (python.set([1]), 'a,b,c', False)
(python.set([1]),) < (python.set([2]),)
(python.set([1]),) <= (python.set([2]),)
(python.set([1]),) > (python.set([2]),)
(python.set([1]),) >= (python.set([2]),)
(python.set([1]),) <= (python.set([1, 2]),)
(python.set([1]),) < (python.set([1, 2]),)
(python.set([1]),) >= (python.set([1, 2]),)
[python.set([1, 2])] > [python.set([1])]
[python.set([1, 2])] >= [python.set([3])]
[python.set([1, 2])] <= [python.set([3])]
[python.set([1])] <= [python.frozenset([1])]
[python.set([1])] < [python.frozenset([1])]
(1, python.set([1, 2]), 0) < (1, python.set([2, 3]), 0)
(1, python.set([1, 2]), 0) >= (1, python.set([2, 3]), 0)
(1, python.set([2]), 0) < (1, python.set([2, 3]), 5)
(dict(a=1).keys(),) < (dict(b=1).keys(),)
(dict(a=1).keys(),) <= (dict(a=1, b=2).keys(),)
(dict(a=1).keys(),) > (python.set(['a', 'b']),)
[[python.set([1])]] < [[python.set([2])]]
[[python.set([1])]] < [[python.set([1, 2])]]
python.sorted([python.set([2]), python.set([1])]) == [python.set([2]), python.set([1])]
python.sorted([python.set([1, 2]), python.set([1])]) == [python.set([1]), python.set([1, 2])]
python.sorted([python.set([1, 2]), python.set([3]), python.set([1])]) == [python.set([1, 2]), python.set([3]), python.set([1])]
python.sorted([(python.set([2]), 1), (python.set([1]), 2)])[0][1]
python.max([python.set([1]), python.set([2])]) == python.set([1])
python.min([python.set([1]), python.set([2]), python.set()]) == python.set()
python.max([python.set([1]), python.set([1, 2]), python.set([3])]) == python.set([1, 2])
python.max((python.set([1]), 2), (python.set([3]), 1))[1]
python.min((python.set([1]), 2), (python.set([3]), 1))[1]
# --- set methods: what is looked up one by one, and what is made a set first
python.set([python.frozenset()]).issuperset([python.set()])
python.set([1]).issuperset([2, []])
python.set([1]).issuperset([1, []])
python.set([1]).issuperset([])
python.set([1, 2]).issuperset([True, 2.0])
python.set([1, 2]).issuperset((2, 1, 2))
python.set([1, 2]).issuperset('ab')
python.set(['a', 'b']).issuperset('ab')
python.set(['a', 'b']).issuperset(dict(a=1))
python.set(['a', 'b']).issuperset(dict(a=1).keys())
python.set([('a', 1)]).issuperset(dict(a=1).items())
python.set([1]).issuperset(dict(a=[1]).items())
python.set([('a', 1)]).issuperset(dict(a=1, b=[2]).items())
python.set([1]).issuperset(1)
python.frozenset([1, 2]).issuperset([1])
python.frozenset([1, 2]).issuperset(python.set([1, 3]))
python.set([1]).issubset([2, []])
python.set([1]).issubset(python.range(3))
python.set([1]).isdisjoint([1, []])
python.set([1]).isdisjoint([2, []])
python.set([python.frozenset()]).isdisjoint([python.set()])
dict(a=[1]).items().isdisjoint(python.set([1, 2]))
dict(a=[1]).items().isdisjoint(python.set([1]))
dict(a=[1]).items().isdisjoint([1, 2])
dict(a=[1]).items().isdisjoint(dict(b=1, c=2).keys())
dict(a=[1]).items().isdisjoint(dict(b=1).keys())
dict(a=1).items().isdisjoint(dict(a=1, b=2).items())
dict(a=1).items().isdisjoint(dict(a=2, b=2).items())
dict(a=1).keys().isdisjoint(dict(a=2, b=2).items())
dict(a=1).keys().isdisjoint(python.set(['a', 'b']))
dict(a=1).keys().isdisjoint(python.frozenset(['c', 'b']))
dict(a=1).keys().isdisjoint([[]])
dict(a=1).keys().isdisjoint(dict(a=1).values())
dict(a=1, b=2).keys().isdisjoint(dict(c=[]).values())
dict(a=1).keys().isdisjoint('xyz')
dict(a=1).keys().isdisjoint('xya')
python.callable(dict(a=1).keys().isdisjoint)
python.callable(dict(a=1).items().isdisjoint)
dict(a=1).values().isdisjoint
dict(a=1).values().isdisjoint([2])
dict(a=1).values().isdisjoint()
dict(a=1).values().count(1)
dict(a=1).values().index(1)
dict(a=1).values() < dict(a=1, b=2).values()
dict(a=1).keys() < dict(a=1, b=2).keys()
python.list(python.reversed(dict(a=1, b=2).values()))
dict(a=1).values()[0]
python.bool(dict().values())
python.str(dict(a=[1]).values())
python.repr(dict(a=dict(b=2)).items())
# --- where Python stops walking, so that what comes after is not hashed
python.set([1]).intersection([1, []])
python.set([1]).intersection([[], 1])
python.set().intersection([[]])
python.set().intersection([])
python.set([1, 2]).intersection([1, 1, []])
python.sorted(python.set([1, 2]).intersection([1, 2, []]))
python.sorted(python.set([1, 2]).intersection([2, 1.0, True, []]))
python.set([1]).intersection([1, []], [1])
python.set([1]).intersection([1], [1, []])
python.set([1]).intersection([1], [[], 1])
python.set([1]).intersection([2], [[]])
python.set([1]).intersection([True, []])
python.set([1]).intersection((1, dict()))
python.set(['a']).intersection('abc')
python.set(['a']).intersection(dict(a=1, b=2))
python.frozenset([1]).intersection([1, []])
python.type(python.frozenset([1]).intersection([1, []]))
(lambda s: [s.intersection_update([1, []]), s][1])(python.set([1]))
(lambda s: [s.intersection_update([[], 1]), s][1])(python.set([1]))
(lambda s: [s.intersection_update([2, 3], [[]]), s][1])(python.set([1]))
python.set([1]).issubset([[], 1])
python.set([1, 2]).issubset([1, 1, []])
python.set().issubset([[]])
python.set().issubset([])
python.set().issubset('')
python.set([1]).issubset(1)
dict().pop([], 0)
dict().pop(dict(), 0)
dict().pop([])
dict().pop(python.set(), None)
dict().pop((1, []), 'no')
dict(a=1).pop([], 0)
dict(a=1).pop([])
(lambda d: [d.pop('a'), d.pop([], 5), d])(dict(a=1))
(lambda d: [d.clear(), d.pop([], 5)])(dict(a=1))
xacro.dotify(dict()).pop([], 0)
dict().get([], 0)
dict().setdefault([], 0)
[] in dict()
# --- methods that take any number of arguments, and none by name
python.set([1]).update(z=1)
python.set([1]).union(z=1)
python.set([1]).intersection(z=1)
python.set([1]).difference(z=1)
python.set([1]).intersection_update(z=1)
python.set([1]).difference_update(z=1)
python.frozenset([1]).union(z=1)
python.frozenset([1]).intersection(z=1)
python.frozenset([1]).difference(z=1)
python.set([1]).symmetric_difference(other=[1])
python.set([1]).issubset(other=[1])
python.set([1]).add(elem=1)
math.gcd(4, x=2)
math.gcd(12)
math.gcd(-12, 18, 8)
math.hypot(3, y=4)
[1].append(object=1)
'a'.strip(chars='a')
'a'.join(iterable=['a'])
dict(a=1).get(key='a')
dict(a=1).update(b=2)
(lambda d: [d.update(b=2), d][1])(dict(a=1))
(lambda d: [d.update([('c', 3)], b=2), d][1])(dict(a=1))
(lambda d: [d.update(dict(c=3), a=0), d][1])(dict(a=1))
dict(a=1).update(1, 2)
# --- math.fmod
math.fmod(float('nan'), 0)
math.fmod(1, float('nan'))
math.fmod(float('inf'), 1)
math.fmod(float('-inf'), 1)
math.fmod(1, 0)
math.fmod(0, 0)
math.fmod(5, float('inf'))
math.fmod(-5, float('-inf'))
math.fmod(-0.0, float('inf'))
math.fmod(float('inf'), float('nan'))
math.fmod(float('nan'), float('nan'))
math.fmod(float('inf'), float('inf'))
math.fmod(7, -3)
math.fmod(-0.0, 3)
math.fmod(6, 3)
math.fmod(-6, 3)
math.fmod(1e308, 1e-308)
math.fmod(5.5, 2)
math.fmod(2**70, 3)
math.fmod(2**2000, 3)
math.fmod(True, 2)
math.fmod('1', 2)
# --- the functions of the xacro namespace that print
xacro.print_location()
xacro.print_location(1)
xacro.fatal('a', x=1)
xacro.fatal()
xacro.fatal('stop', 1)
xacro.message('a', color='red')
xacro.message('a', nosuch=1)
xacro.message('a', 1, [2])
xacro.warning('a', print_location=False)
xacro.error('a')
xacro.error()
xacro.message()
xacro.warning()
# --- classes of values, functions as keys, and text beyond the first 65,536 characters
python.type(python.len)()
python.type(None)()
python.type(None)() is None
python.type(dict().keys())()
python.type(lambda: 1)()
python.type(lambda: 1) is python.type(lambda: 2)
python.str(python.type(lambda: 1))
python.type(python.len) is python.type(python.abs)
python.str(python.type(python.len))
python.str(python.type(math))
python.type(python.range(1))(3)
python.type(python.slice(1))(3)
python.type(1)('7')
python.type('a')(7)
python.type(())('ab')
python.type(dict())(a=1)
python.type(1.5)('2')
python.type(True)(0)
python.type(python.set())('aa')
python.type(python.frozenset())('aa')
python.type(dict().values())()
python.type(dict().items())()
python.type(python.int)
python.type(python.type(1)) is python.type
math.floor(True)
math.ceil(False)
math.trunc(True)
math.floor(2**70)
math.ceil(-2**70)
math.isclose(1)
math.isclose(1, 2, 3)
math.isclose(1, 1.0000000001)
math.isclose(1, 1.1, nosuch=0.2)
math.isclose(1, 1.1, rel_tol=-1)
'banana'.replace('a', 'oo')
'banana'.replace('an', 'ANAN', 1)
'aaa'.replace('a', 'bb', 2)
'aaa'.replace('a', 'bb', 0)
'aaa'.replace('a', 'bb', -1)
'aaa'.replace('', '--')
'aaa'.replace('', '--', 2)
''.replace('', 'x')
''.replace('a', 'x')
python.len(python.set([python.len, python.abs, python.len]))
dict([(python.int, 'i')])[python.int]
dict([(python.len, 1)])
python.len in [python.len]
python.len in python.set([python.len])
python.len == python.len
python.len == python.abs
python.int == python.int
python.int != python.float
dict([(python.int, 1), (python.float, 2)])
python.set([math])
dict([(python, 1)])
python.set([xacro])
math == math
math == python
python.sorted([python.len, python.abs])
python.bool(dict(a=1).values())
'y' if dict(a=1).items() else 'n'
not dict().items()
python.bool(python.slice(0))
python.bool(python.len)
python.bool(lambda: 0)
python.bool(python.int)
python.bool(math)
'\U0001f600' > '\uffff'
'a\U0001f600' < 'a\U0001f601'
'a\U0001f600' < 'a\uffff'
python.sorted(['\U0001f600', '\uffff', 'z'])[0] == '\U0001f600'
python.ord(python.max('\U0001f600\uffff'))
python.ord(python.min('\U0001f600\uffff'))
python.len('\U0001f600\uffff')
'\U0001f600\uffff'[::-1] == '\uffff\U0001f600'
'\U0001f600\uffff'.find('\uffff')
python.sorted('\U0001f600\uffffa') == ['a', '\uffff', '\U0001f600']
('\U0001f600',) < ('\uffff',)
['\U0001f600'] > ['\uffff']
python.max(['\U0001f600', '\uffff']) == '\U0001f600'
'\ud83d' < '\U0001f600'
# --- functions and methods as values: which are the same one
python.type(None)(1)
python.type(None)(a=1)
python.str(python.type(None))
python.type(None) is python.type(None)
python.set([dict().keys()])
python.set([python.range(3)])
python.len(python.set([python.range(3), python.range(0, 3), python.range(0, 3, 1)]))
python.set([lambda: 1]) == python.set([lambda: 1])
(lambda f: python.len(python.set([f, f])))(lambda: 1)
(lambda f: dict([(f, 1)])[f])(lambda: 1)
(lambda f: f in [f])(lambda: 1)
(lambda f, g: f == g)(lambda: 1, lambda: 1)
(lambda f: f == f)(lambda: 1)
python.len(python.set([python.str.upper, python.str.upper]))
python.str.upper == python.str.upper
python.str.upper is python.str.upper
'a'.upper == 'a'.upper
'a'.upper == 'b'.upper
python.len(python.set(['a'.upper, 'a'.upper]))
'a'.upper != 'a'.upper
'a'.upper == python.len
'a'.upper == 1
'a'.upper in ['a'.upper]
'a'.upper in [1, 2]
['a'.upper].count('a'.upper)
(lambda m: m == m)('a'.upper)
(lambda m: m in [m])('a'.upper)
(lambda m: [m].index(m))('a'.upper)
'a'.upper is 'a'.upper
python.sorted(['b', 'a'], key='ab'.index)
python.list(python.map('abc'.index, 'cab'))
python.list(python.filter('abc'.count, 'cxb'))
python.max('cab', key='abc'.find)
python.str('a'.upper)[:27]
python.type('a'.upper) is python.type(python.len)
python.callable('a'.upper) if False else 1
# --- xacro.tokenize: more separators
xacro.tokenize('a\\b', '\\\\')
xacro.tokenize('a]b', 'x]')
xacro.tokenize('a]b', ']x')
xacro.tokenize('a^b', '^^')
xacro.tokenize('a-b', '-')
xacro.tokenize('a\\db1', '\\d')
xacro.tokenize('abc', '[:alpha:]')
xacro.tokenize('abc', ']')
xacro.tokenize('abc', '^]')
# --- half of a surrogate pair, which Robot Studio refuses, and the characters next to them
'\ud83dA' < '\ud83dB'
'\ud83dB' < '\ud83dA'
'\ud83d' < '\ud83dA'
'\ud83d\ude00' == '\U0001f600'
'\ud83dA' < '\U0001f600'
'\ud83d\ud83d' < '\ud83d\ud83e'
python.len('\ud83d\ude00')
python.sorted(['\ud83dB', '\ud83dA']) == ['\ud83dA', '\ud83dB']
python.max('\ud83dA', '\ud83dB') == '\ud83dB'
python.len('%c%c' % (55357, 56832))
python.len('%c' % 55357)
python.ord('\ud83d')
python.len('\U0000d83d\U0000de00')
python.len('\udc00')
python.len('a\ud7ffb\ue000c')
python.ord('\ud7ff'), python.ord('\ue000')
'\ud83d'.upper() == '\ud83d'
python.len(python.repr('\ud83d'))
python.repr('\ud83d')
[python.len(s) for s in ['\ud83d' + '\ude00']]
python.len('\ud83d' '\ude00')
python.len(''.join(['\ud83d', '\ude00']))
python.len('\ud83d' * 2)
'\ud83d\ude00'[0] == '\ud83d'
python.len('\x41\101\u0041')
'\U00110000'
'\UFFFFFFFF'
python.len('\U0010ffff')
'%c' % 1114112
'%c' % 1114111 == '\U0010ffff'
'%c' % 56832
'%c' % 55295 == '\ud7ff'
'%c' % 57344 == '\ue000'
# --- characters beyond the basic plane are one character to every method
python.len('%.1s' % '\U0001f600')
'%.1s' % '\U0001f600' == '\U0001f600'
'%-3s|' % '\U0001f600' == '\U0001f600  |'
'%3s|' % '\U0001f600' == '  \U0001f600|'
'%5.1s|' % '\U0001f600x' == '    \U0001f600|'
'%c' % '\U0001f600' == '\U0001f600'
'%3c|' % '\U0001f600' == '  \U0001f600|'
'%c' % 128512 == '\U0001f600'
'\U0001f600'.center(3, '*') == '*\U0001f600*'
'a'.center(3, '\U0001f600') == '\U0001f600a\U0001f600'
'a\U0001f600'.rjust(4) == '  a\U0001f600'
'\U0001f600'.ljust(3, '\U0001f601') == '\U0001f600\U0001f601\U0001f601'
'\U0001f600'.zfill(3) == '00\U0001f600'
python.list('\U0001f600a') == ['\U0001f600', 'a']
python.len(python.list('\U0001f600a\U0001f601'))
python.sorted('\U0001f600a\uffff') == ['a', '\uffff', '\U0001f600']
'\U0001f600a'[0] == '\U0001f600'
'\U0001f600a'[1]
'\U0001f600a'[-1]
'\U0001f600a'[-2] == '\U0001f600'
'\U0001f600a'[::-1] == 'a\U0001f600'
'\U0001f600abc'[1:3]
'\U0001f600abc'[::2] == '\U0001f600b'
'a\U0001f600bc'[::2]
'a\U0001f600bc'[1::2] == '\U0001f600c'
'a\U0001f600bc'[:2] == 'a\U0001f600'
'a\U0001f600bc'[2:]
'a\U0001f600bc'[-3:] == '\U0001f600bc'
python.max('\U0001f600a') == '\U0001f600'
python.min('\U0001f600\uffff') == '\uffff'
python.len('\U0001f600' * 3)
('\U0001f600' * 3)[1] == '\U0001f600'
'x'.join('\U0001f600a') == '\U0001f600xa'
'\U0001f600a'.partition('a') == ('\U0001f600', 'a', '')
'\U0001f600a'.find('a')
'a\U0001f600b\U0001f600'.rfind('\U0001f600')
'a\U0001f600b\U0001f600c'.rindex('c')
'\U0001f600a\U0001f600'.count('\U0001f600')
'ab\U0001f600'.strip('\U0001f600')
'\U0001f600ab\U0001f600'.strip('\U0001f600') == 'ab'
'\U0001f600ab'.lstrip('\U0001f600')
'\U0001f600a'.replace('', '-') == '-\U0001f600-a-'
'\U0001f600a'.replace('', '-', 2) == '-\U0001f600-a'
'\U0001f600 a'.split() == ['\U0001f600', 'a']
'a\U0001f600b'.split('\U0001f600')
python.list(python.reversed('\U0001f600a')) == ['a', '\U0001f600']
python.list(python.enumerate('\U0001f600a'))[1]
python.list(python.zip('\U0001f600a', 'xy'))[1]
python.len(python.repr('\U0001f600'))
python.repr('\U0001f600') == "'\U0001f600'"
'\U0001f600' in '\U0001f600a'
'\U0001f600a'.startswith('\U0001f600')
'\U0001f600a'.startswith('a', 1)
'a\U0001f600'.endswith('\U0001f600')
'a\U0001f600b'.endswith('a', 0, 1)
'a\U0001f600b'.endswith('\U0001f600', 0, 2)
'a\U0001f600b'.find('b', 2)
'a\U0001f600b'.find('b', 3)
'a\U0001f600b'.count('', 0, 2)
'a\U0001f600b'.count('')
'\U0001f600\t'.expandtabs(4) == '\U0001f600   '
'a\U0001f600b'.rpartition('\U0001f600') == ('a', '\U0001f600', 'b')
'\U0001f600a\U0001f600b'.rsplit('\U0001f600', 1) == ['\U0001f600a', 'b']
'a\U0001f600b'.splitlines() == ['a\U0001f600b']
python.len(python.set('\U0001f600\U0001f600a'))
python.sorted(python.set('\U0001f600a')) == ['a', '\U0001f600']
dict(python.zip('\U0001f600a', [1, 2]))['\U0001f600']
'\U0001f600a'.isascii()
'\U0001f600'.removeprefix('\U0001f600') == ''
'a\U0001f600'.removesuffix('\U0001f600')
xacro.tokenize('a\U0001f600b', '\U0001f600')
python.float('1\U0001f600') if False else 1
python.int('\U0001d7d9')
python.float('\U0001d7d9.5')
python.len('%s' % ['\U0001f600'])
python.str(['\U0001f600']) == "['\U0001f600']"
python.len('%r' % '\U0001f600')
python.len('%a' % '\U0001f600')
'%a' % '\U0001f600'
'%a' % '\xe9\u20ac'
# --- "is": one object or two
() is ()
python.tuple([]) is ()
() is not ()
(1,) is ()
(lambda a: a is a)(python.set())
True is 1
1 is 1.0
nan is None
nan is 1.5
nan is not None
inf is inf
'ab' is 'ab'
'' is ''
python.len is python.len
python.int is python.int
python.int is python.float
dict is python.dict
(lambda n: n is None)(float('nan'))

# --- what Robot Studio refuses on purpose (docs/xacro.md says why)
nan is nan
nan is not nan
(lambda n: n is n)(float('nan'))
nan in [nan]
[nan].count(nan)
[nan].index(nan)
[nan] == [nan]
(nan, 1) < (nan, 2)
dict(a=nan) == dict(a=nan)
(lambda n: n in dict([(n, 1)]))(nan)
python.len(python.set([nan, 1]))
python.len(dict([(nan, 1)]))
python.min(python.set([python.frozenset([1]), python.frozenset([2])])) is None
python.max(python.set([python.frozenset([1]), python.frozenset([2])])) is None
python.hash('a') == python.hash('a')
python.hash(None) == python.hash(None)
python.hash(python.frozenset([1])) == python.hash(python.frozenset([1]))
python.hash(python.len) == python.hash(python.len)
python.hash(('a', 1)) == python.hash(('a', 1))
python.vars() is None
python.NoneType
NoneType
python.True
python.None
python.complex(1, 2)
1j
(1) ** 0.5 + 2j
python.type('X', (), dict()) is None
f'a'
b'a'
'''a'''
...
python.max(*[1, 2])
python.dict(**dict(a=1))
[*[1, 2]]
(x := 1)
(lambda *, x: x)(x=1)
(lambda x, *, y: x + y)(1, y=2)
[a for *a, b in [[1, 2, 3]]]
[a for a, *b in [[1, 2, 3]]]
(lambda x, /: x)(1)
(lambda x, /, y: x + y)(1, y=2)
(lambda x=1, /, y=2: x + y)(5)
(lambda /: 1)()
(lambda L: [[0 for L[0] in [5, 6]], L])([1, 2])
(lambda d: [[0 for d['k'] in [5, 6]], d])(dict(a=1))
(lambda d: [[0 for d.k in [5, 6]], d])(xacro.dotify(dict(a=1)))
1if 1else 2
1 if 1else 2
0x1for x in [1]
1or 2
1and 2
1in [1]
1is 1
1not in [2]
[1for x in [1]]
0b1and 1
1.5if 1 else 2
1.if 1 else 2
1e5if 1 else 2
0o7if 1 else 2
1_0if 1 else 2
dict(a=1).values().mapping
dict(a=1).keys().mapping == dict(a=1)
# --- int() with a base: the base is looked at before the value
python.int(None, True)
python.int('', 2**70)
python.int('', -2**70)
python.int(base=2)
python.int('11', base=2)
python.int('z', 36)
python.int('1', 37)
python.int('1', 1)
python.int('1', -1)
python.int('1', 0)
python.int('0x1f', 0)
python.int(1, 10)
python.int(1.5, 10)
python.int(None, 10)
python.int('1', None)
python.int('1', 2.0)
python.int('1', '2')
python.int('1', True)
python.int('1', False)
python.int([], 99)
# --- str() by name, and with an encoding, which is for bytes
python.str(object=5)
python.str(object='a')
python.str(object=None)
python.str('a', 'utf-8')
python.str('a', errors='strict')
python.str(1, 'utf-8')
python.str(1, errors='strict')
python.str(encoding='utf-8')
python.str(errors='x')
python.str('a', encoding=1)
python.str(encoding=1)
python.str('a', 'utf-8', 'strict', 1)
python.str(1, 2)
# --- issubclass(): the first argument is looked at when a class is reached
python.issubclass(None, ())
python.issubclass(None, ((), ()))
python.issubclass(None, (python.int,))
python.issubclass(1, ((), python.int))
python.issubclass(python.int, ())
python.issubclass(python.int, (python.str, ()))
python.issubclass(None, 5)
python.issubclass(python.int, 5)
python.issubclass(python.int, (python.int, 5))
python.issubclass(python.int, (python.str, 5))
python.issubclass(python.bool, (python.str, (python.float, python.int)))
python.isinstance(1, (python.int, 5))
python.isinstance(1, (python.str, 5))
python.isinstance(1, ((), ()))
# --- slices are ordered as the tuples of their three parts
python.slice(1) < python.slice(2)
python.slice(1) < python.slice(1)
python.slice(1) <= python.slice(1)
python.slice(1) >= python.slice(1)
python.slice(1) > python.slice(0)
python.slice(1, 2) < python.slice(1, 3)
python.slice(1, 2, 3) < python.slice(1, 2, 4)
python.slice(0, 5) < python.slice(1)
python.slice(None) < python.slice(1)
python.slice(None) <= python.slice(None)
python.slice(None) < python.slice(None)
python.slice('a') < python.slice('b')
python.slice('a') < python.slice(1)
python.slice(1) < 1
python.slice(1) < (None, 1, None)
(lambda s: [s <= s, s >= s, s < s, s > s])(python.slice(None))
(lambda s: [s <= s, s < s])(python.slice([], python.dict()))
python.sorted([python.slice(2), python.slice(1)])
python.sorted([python.slice(1, 9), python.slice(1, 3), python.slice(0, 7)])
python.min(python.slice(1), python.slice(1))
python.max(python.slice(1, 2), python.slice(1, 3))
python.slice(python.slice(1)) < python.slice(python.slice(2))
# --- zip(strict=...)
python.list(python.zip([1, 2], 'ab', strict=True))
python.list(python.zip([1, 2], 'a', strict=True))
python.list(python.zip([1], 'ab', strict=True))
python.list(python.zip([1, 2], 'ab', 'x', strict=1))
python.list(python.zip([1], 'ab', 'xyz', strict=1))
python.list(python.zip([1, 2], 'a', 'xyz', strict=1))
python.list(python.zip([1, 2], 'ab', 'xyz', strict=1))
python.list(python.zip([], 'ab', strict=1))
python.list(python.zip([1], [], [], strict=1))
python.list(python.zip([1, 2], 'ab', 'x', strict=None))
python.list(python.zip([1, 2], 'ab', 'x', strict=[]))
python.list(python.zip([1, 2], 'a', strict='yes'))
python.list(python.zip(strict=True))
python.list(python.zip([1, 2], strict=True))
python.list(python.zip([1, 2], 'ab', strict=False))
python.list(python.zip([1, 2], 'ab', strictly=True))
python.list(python.zip([1, 2], 5, strict=True))
python.list(python.zip([1, 2], 'ab', strict=True, fill=1))
# --- math.isclose() takes its two numbers by name as well
math.isclose(1, b=0)
math.isclose(a=1, b=1)
math.isclose(b=1, a=1.0000000001)
math.isclose(1, b=1.1, rel_tol=0.1)
math.isclose(1, a=1)
math.isclose(1, 1, b=1)
math.isclose(a=1)
math.isclose(b=1)
math.isclose()
math.isclose(1, b='x')
math.isclose(1, 1, c=1)
# --- what grows without end overflows, and the rest has a place it does not reach
math.degrees(2**1023)
math.degrees(1e308)
math.degrees(-1e308)
math.radians(1e308)
math.degrees(math.inf)
math.radians(math.nan)
math.degrees('1')
math.degrees(2**1024)
math.atanh(1)
math.atanh(-1)
math.atanh(2)
math.log1p(-1)
math.log1p(-2)
math.sinh(1000)
math.sinh(-1000)
math.cosh(1000)
math.expm1(1000)
math.exp(-1000)
math.expm1(-1000)
math.tanh(1000)
math.asinh(1e308)
math.acosh(0.5)
math.asin(2)
math.fabs(-math.inf)
math.sin(math.inf)
math.exp(math.inf)
math.sinh(math.inf)
math.atanh(math.nan)
# --- a bitwise operator takes no float, however big the int beside it
(2**1024) & 0.0
0.0 | (2**1024)
(2**1024) ^ 1.5
(2**1024) << 0.0
1.5 >> (2**1024)
1 & 1.0
1.0 | 1
1 ^ 1.0
1 << 1.0
1.0 >> 1
True & 1.0
2.0 & 2.0
(2**1024) + 0.0
(2**1024) * 0.0
(2**1024) < 0.0
(2**1024) == 0.0
# --- round() of a float to any number of places
python.repr(round(0.0, -309))
python.repr(round(-0.0, -309))
python.repr(round(123.456, -400))
python.repr(round(-123.456, -400))
python.repr(round(123.456, -308))
python.repr(round(1.7976931348623157e308, -308))
python.repr(round(1.7976931348623157e308, -307))
python.repr(round(-1.7976931348623157e308, -308))
python.repr(round(9.5e307, -308))
python.repr(round(4.5e307, -308))
python.repr(round(5e307, -308))
python.repr(round(5.5e307, -308))
python.repr(round(1.5e308, -308))
python.repr(round(2.5e-324, 323))
python.repr(round(5e-324, 323))
python.repr(round(5e-324, 324))
python.repr(round(-5e-324, 323))
python.repr(round(1e-323, 323))
python.repr(round(1.5e-40, 40))
python.repr(round(2.5e-40, 40))
python.repr(round(1.23456789e-35, 40))
python.repr(round(1.23456789e-35, 31))
python.repr(round(1.23456789e-35, 43))
python.repr(round(0.1, 31))
python.repr(round(0.1, 400))
python.repr(round(0.1, 2**70))
python.repr(round(0.1, -2**70))
python.repr(round(-0.1, -2**70))
python.repr(round(1e22, -22))
python.repr(round(5e22, -23))
python.repr(round(1.5e23, -23))
python.repr(round(2.5e23, -23))
python.repr(round(123456.789, -2))
python.repr(round(150.0, -2))
python.repr(round(250.0, -2))
python.repr(round(-250.0, -2))
python.repr(round(-0.4, 0))
python.repr(round(-0.0, 5))
python.repr(round(2.675, 2))
python.repr(round(1e300, -300))
python.repr(round(5e299, -300))
python.repr(round(5.000000000000001e299, -300))
python.repr(round(math.inf, -400))
python.repr(round(math.nan, 400))
python.repr(round(1.5, None))
python.repr(round(1e16 + 2, -1))
python.repr(round(9007199254740993.0, -1))
# --- % formatting: a range is one argument, and may be left unused
'%s' % python.range(3)
'%s %s' % python.range(2)
'' % python.range(2)
'%s' % python.range(0)
'%d' % python.range(1)
'%r' % python.range(1, 7, 2)
'%(a)s' % python.range(2)
'x' % python.range(0)
'%s' % (python.range(2),)
'%s %s' % (python.range(2), 1)
'%%' % python.range(5)
# --- a position in a list and a width are ints that fit, read before anything else
(lambda L: [L.insert(2**70, None), L])([3, 1])
(lambda L: [L.insert(-2**70, None), L])([3, 1])
(lambda L: [L.insert(2**63 - 1, None), L])([3, 1])
(lambda L: [L.insert(-2**63, None), L])([3, 1])
(lambda L: [L.insert(2**63, None), L])([3, 1])
(lambda L: [L.insert('a', None), L])([3, 1])
(lambda L: [L.insert(1.0, None), L])([3, 1])
(lambda L: [L.insert(None, None), L])([3, 1])
(lambda L: [L.pop(2**70), L])([3, 1])
(lambda L: [L.pop(-2**70), L])([3, 1])
(lambda L: [L.pop(2**70), L])([])
(lambda L: [L.pop(None), L])([])
(lambda L: [L.pop('a'), L])([])
(lambda L: [L.pop(5), L])([])
(lambda L: [L.pop(2**63 - 1), L])([3, 1])
'a'.ljust(2**70, None)
'a'.rjust(2**70, None)
'a'.center(2**70, None)
'a'.ljust('x', None)
'a'.ljust(3, None)
'a'.rjust(3, 'xy')
'a'.ljust(2**70)
'a'.zfill(2**70)
# --- a name that a comprehension binds is its own from the start
(lambda x: [y for y in [1] for x in x])([1, 2])
(lambda x: [x for y in [1] for x in x])([1, 2])
(lambda x: [x for x in x])([1, 2])
(lambda x: [x for x in x for x in [x, x]])([1, 2])
(lambda x: [(x, y) for y in x for x in [y]])([1, 2])
[x for x in [1] if x for y in [y]]
[y for x in [1] for y in [y]]
[y for x in [1] if y for y in [2]]
(lambda y: [y for x in [1] if y for y in [2]])(5)
(lambda y: [x for x in [y]])(5)
(lambda y: [x for x in [1] for z in [y]])(5)
(lambda y: [[y for y in [x]] for x in [y, y + 1]])(5)
(lambda y: [(lambda: y)() for x in [1] for y in [x + 1]])(5)
(lambda a, b: [a for (a, b) in [(b, a)]])(1, 2)
(lambda a, b: [a for (a, b) in [(1, 2)] for c in [b]])(7, 8)
(lambda a, b: [c for c in [b] for (a, b) in [(c, a)]])(7, 8)
(lambda k: python.dict((k, v) for v in [1] for k in [k]))(3)
(lambda k: python.list(k for v in [1] for k in [k]))(3)
python.sum(q for q in [q])
# --- an escape cut short is no string
'\x'
'\x4'
'\x4g'
'\u12'
'\u123'
'\U0001'
'\U0010FFF'
'\x41\u0041\U00000041'
'a\x'
'\x' + 'a'
r'\x'
'\\x'
# --- names in any script, read as Python reads them
(lambda größe: größe + 1)(2)
[é for é in [1, 2]]
(lambda π: π * 2)(3)
(lambda 名前: 名前)(5)
(lambda ｘ: x)(7)
(lambda x: ｘ)(8)
(lambda ℌ: H)(9)
(lambda a·b: a·b)(1)
(lambda ·a: 1)(1)
(lambda x١: x١)(1)
(lambda ١x: 1)(1)
(lambda ℘: ℘)(4)
(lambda ℮: ℮)(4)
(lambda ª: a)(1)
(lambda ǅ: ǅ)(1)
(lambda ẞ: ẞ)(1)
python.dict(é=1)
python.dict(é=1)['é']
python.dict(ﬁ=1)
python.dict(ﬁ=1) == python.dict(fi=1)
(lambda á: á)(1)
'x'.üpper()
math.π
é
1 × 2
1 − 2
½
①
(lambda x: x)(x·=1)
''._＿class__
(lambda 𝓐: A)(3)
1 + 😀
# --- a namespace is a dict of what it holds in xacro, and has no text here
python.len(python.str(math)) > 100
python.len('%s' % math) > 100
python.len(python.repr([python])) > 100
python.len(python.str(xacro)) > 10
'' + python.str(math)[0]
# --- names that xacro refuses, and constructs that are not expressions
().__class__
(1).__add__(2)
__import__('os')
1 if True else x.__class__
'a'._private
[x for x in [1]
(1 +
1 +
f(a=1, a=2)
(lambda x, x: 1)
x = 1
import os
print('a')
"""


# What Python gives since 3.12, and gave otherwise before.
SINCE_312 = r"""
# --- sum() of floats keeps what each addition rounds off
python.sum([0.1] * 10)
python.sum([0.1] * 10) == 1.0
python.sum([0.1, 0.2, 0.3])
python.sum([0.1, 0.2, 0.3]) == 0.6
python.sum([0.1] * 10, 0.0)
python.sum([0.1] * 10, 0.5)
python.sum([0.1] * 10, 5)
python.sum((0.1, 0.2, 0.3, 0.4))
python.sum(v * 0.1 for v in python.range(10))
python.sum([0.1 * v for v in python.range(1, 30)])
python.sum([1e100, 1.0, -1e100])
python.sum([1e16, 1.0, 1.0])
python.sum([1e16, 1.0, 1.0, -1e16])
python.sum([1.0, 1e-16, 1e-16, 1e-16, 1e-16])
python.sum([1e-16, 1e-16, 1.0, -1.0])
python.sum([0.7, 0.1, 0.2, -1.0])
python.sum([3.75, -2.5, 1e-20, 1e22, -1e22])
python.sum([pi, e, tau, -pi, -e])
python.sum([1 / 3] * 3)
python.sum([2 / 3] * 30)
python.sum([0.01] * 100)
python.sum([1e308, 1e308, -1e308])
python.sum([1e308, -1e308, 1e308, -1e308, 0.1, 0.2])
python.sum([inf, 1.0, -1.0])
python.sum([inf, 0.1, -inf])
python.sum([0.1, 0.2, nan])
python.sum([-0.0])
python.sum([-0.0], -0.0)
python.sum([-0.0, 0.0], -0.0)
python.sum([5e-324, 5e-324, -5e-324])
python.sum([], 0.1)
python.sum([0.1], 0.2)
python.sum(dict([(0.1, 1), (0.2, 2), (0.3, 3)]))
python.sum([0.1, 0.2, 0.3], -0.6)
python.round(python.sum([0.1] * 7), 20)
'%.17g' % python.sum([0.1] * 3)
python.sum([python.sum([0.1] * 10), python.sum([0.2] * 5), -2.0])
# the rounding is counted from the first float on, and no further than what is not a number
python.sum([1, 2, 0.1, 0.2, 0.3])
python.sum([0.1] * 10, False)
python.sum([0.1] * 10, True)
python.sum([0.1, 0.2, 0.3, [1]])
python.sum([0.1, 0.2, 0.3, None])
python.sum([[0.1], [0.2]], [])
python.sum([(0.1,), (0.2,)], ())
python.sum([1] + [0.1] * 10)
python.sum([3, 4, 0.1, 0.2, 0.3], 0.5)
python.sum([1, 1e-16, 1e-16, 1e-16, 1e-16])
python.sum([True, 1e-16, 1e-16, 1e-16, 1e-16])
python.sum([True, False, 0.1, 0.2, 0.3])
# --- issubset() of what is not a set stops once nothing is missing
python.set([1]).issubset([1, []])
python.set([1, 2]).issubset([2, 1, []])
python.set([1, 2]).issubset((1, 2, dict()))
python.set([1]).issubset([True, []])
python.set([1]).issubset([1.0, [], []])
python.frozenset([1]).issubset([1, []])
python.set(['a']).issubset(['a', []])

# --- a slice is a key, by its three parts
dict(a=1)[python.slice(1)]
dict([(python.slice(1), 'x')])[python.slice(None, 1)]
dict([(python.slice(1, 2, 3), 'x')])[python.slice(1.0, 2, True + 2)]
dict([(python.slice(1), 'x')]).get(python.slice(2), 'none')
python.set([python.slice(1)])
python.len(python.set([python.slice(1), python.slice(None, 1, None), python.slice(2)]))
python.slice(1) in python.set([python.slice(1)])
python.slice(1, 2) in dict([(python.slice(1, 2), 0)])
python.frozenset([python.slice(1, 2)]) == python.frozenset([python.slice(1, 2)])
(python.slice(1), 2) in dict([((python.slice(1), 2), 3)])
python.set([python.slice([1])])
dict([(python.slice(1, [2]), 1)])
python.set([python.slice(dict(a=1))])
[1, 2, 3].count(python.slice(1))
[python.slice(1), 2].index(python.slice(None, 1, None))
dict(a=1)[1:2]
dict(a=1)[:]
dict(a=1)[::-1]
dict([(python.slice(1, 2), 'x')])[1:2]
dict([(python.slice(None, None, None), 'all')])[:]
dict(a=1)[[1]:2]
python.len((dict(a=1) | dict(a=1, b=2))[1:])
xacro.dotify(dict(a=1))[1:2]
python.set([1, 2])[0:1]
(5)[0:1]
None[:]

# --- an int answers is_integer() as a float does
(1).is_integer()
(0).is_integer()
(-7).is_integer()
(2 ** 70).is_integer()
True.is_integer()
python.int('12').is_integer()
(1).is_integer(1)
[v.is_integer() for v in [1, 1.0, 1.5, True]]
# --- a flag is anything that is true or false, where it had to be an int before
python.sorted([3, 1, 2], reverse=None)
python.sorted([3, 1, 2], reverse=1.5)
python.sorted([3, 1, 2], reverse='a')
python.sorted([3, 1, 2], reverse=[])
(lambda L: [L.sort(reverse=None), L])([3, 1, 2])
(lambda L: [L.sort(reverse='a'), L])([3, 1, 2])
'a,b'.splitlines(None)
'a,b'.splitlines(1.5)
'a,b'.splitlines(2**70)
'a\nb'.splitlines('x')
'a\nb'.splitlines([])
'a\nb'.splitlines(keepends=None)
"""

# What Python 3.12 and 3.13 give, and 3.14 does not.
IN_312_313 = r"""
# --- sum(): an int among the floats is added as it is, and what that rounds off is lost
python.sum([1e16, 1, -1e16])
python.sum([1e16, 1, 1, -1e16])
python.sum([1e100, 1, -1e100])
python.sum([1e16, 1, 1.0, 1, 1.0])
python.sum([1e16, 1, 1, 1.0, 1.0])
python.sum([1e16, 1.0, 1, 1.0, -1e16])
python.sum([1e16, 1.0, 1.0, 1, 1, -1e16])
python.sum([1e16, 3, -1e16, 0.5])
python.sum([9007199254740992.0, 1, 1, 1])
python.sum([9007199254740992.0, 1.0, 1, 1.0, 1])
python.sum([1e-16, 1, 1e-16, 1, 1e-16])
python.sum([0.1, 1, -1, 0.2])
python.sum([1, 2, 0.1, 0.2, 3, 0.3])
python.sum([1e16, True, -1e16])
python.sum([1e16, True, 1.0, True, 1.0])
python.sum([0.1, True, -1, 0.2])
python.sum([1e16, 1, -1e16], 0.0)
python.sum([1, -1e16], 1e16)
python.sum([1, 1, -1e16], 1e16)
python.sum([1e16, 2 ** 31 - 1, -1e16, 0.5])
python.sum([1e16, -2 ** 31, -1e16, 0.5])
python.sum(v for v in [1e16, 1, -1e16])
python.sum((1e16, 1, 1.0, -1e16))
python.sum([0.1, 0.2, 1, 0.3]) == 1.6
python.sum([1e16, 1, 1.0, 1, 1.0]) - 1e16
"""


# White space, line breaks and comments: what stands between the tokens of an
# expression. Each is a string of its own here, since a line of the lists
# above cannot hold a line break. xacro strips an expression with
# str.strip(), which knows more white space than Python's tokenizer does:
# a no-break space is taken off the two ends and is an error in between.
LAYOUT = [
    "1 +\n1",
    "1\n+ 1",
    "1\n2",
    "1\n 2",
    "1 +\n 1",
    "1 +\n\t1",
    "1 and\n 1",
    "not\n 1",
    "lambda:\n 1",
    "1 if\n 1 else 2",
    "1 +\n 'a",
    "1 +\n 1)",
    "1 + # c\n 1",
    "1 +\n  2\n 3",
    "1\n  2\n 3",
    "1,\n 2",
    "[1,\n 2]\n 3",
    "1\n \\\n2",
    "1 +\n \\\n2",
    "(1 +\n1)",
    "[1,\n 2]",
    "[1,\n\n\n 2]",
    "python.dict(a=1,\n b=2)['b']",
    "(\n1\n)",
    "(1\n,\n2)",
    "1 +\r1",
    "(1 +\r1)",
    "(1 +\r\n1)",
    "1 + 1 # two",
    "1 + 1 #",
    "1#",
    "1 # c\n+ 1",
    "# c\n1 + 1",
    "# c\n# d\n\n1 + 1",
    "# c\n 1 + 1",
    "#c\n\t1",
    "#\n1",
    "1 + 1\n# c",
    "1 + 1\n  # c",
    "1 + 1\n\n# c\n\n#d",
    "1 + 1\n# c\n2",
    "[1, # one\n 2]",
    "[1, # one\r 2]",
    "[1 # ]\n]",
    "(1 # )",
    "'#'",
    "''#'",
    "'a # b' # c",
    "1 + \\\n1",
    "1 + \\\r\n1",
    "1 + \\\r1",
    "1 + \\ \n1",
    "1 + \\1",
    "1 \\",
    "1 \\\n",
    "1 + \\\n\\\n1",
    "1 + \\\n   1",
    "[1, \\\n 2]",
    "'a' \\\n 'b'",
    "'a\\\nb'",
    "'a\nb'",
    "'a\rb'",
    "'a\\\rb'",
    "'a\\\r\nb'",
    "# c\n\\\n 1",
    "# c\n \\\n1",
    "\\\n 1",
    "\\\n1",
    "# c\n\\\n\\\n 1",
    "1 \\\n# c",
    "1 \\\n\n2",
    "(1 + \\\n# c\n 2)",
    "1\t+\t1",
    "1 +\u00a01",
    "\u00a01 + 1",
    "1 + 1\u00a0",
    "\u20031 + 1\u2003",
    "1 +\u20031",
    "\ufeff1 + 1",
    "1 + 1\ufeff",
    "1 +\ufeff1",
    "\u00851 + 1\u0085",
    "1 +\u00851",
    "\u20281 + 1\u2029",
    "1 +\u20281",
    "(1 +\u20281)",
    "1 +\u200b1",
    "'\u00a0'.strip() == ''",
    "'a\u2003b'.split()",
    "'\u00a0' + 'a' # \u00a0",
    "1 #\u00e9\u00a0",
    "(lambda a\u0301: \u00e1)(1)",
    "(lambda \u00e1: a\u0301)(1)",
    "(lambda a\u0301: a\u0301 + 1)(1)",
    "  1 + 1  ",
    "\n\n1 + 1\n\n",
    "\t1 + 1\t",
]


def lines_of(text: str) -> list[str]:
    out = []
    for line in text.splitlines():
        line = line.strip()
        if not line or line.startswith("#"):
            continue
        assert "}" not in line and "$" not in line, line
        out.append(line)
    assert len(out) == len(set(out)), [e for e in out if out.count(e) > 1]
    return out


def expressions() -> list[str]:
    assert len(LAYOUT) == len(set(LAYOUT))
    return lines_of(EXPRESSIONS) + LAYOUT


def evaluate(expr: str) -> dict[str, str]:
    """What the official xacro makes of ${expr}, as the text it would write."""
    symbols = xacro.Table(xacro._global_symbols)  # noqa: SLF001
    try:
        with contextlib.redirect_stderr(io.StringIO()), warnings.catch_warnings():
            warnings.simplefilter("ignore")
            return {"expr": expr, "value": str(xacro.eval_text("${" + expr + "}", symbols))}
    except Exception as exc:  # noqa: BLE001
        # eval_text() wraps what an expression raises to add where it happened.
        inner = getattr(exc, "exc", None) or exc
        return {"expr": expr, "error": type(inner).__name__}


def main() -> int:
    check = len(sys.argv) > 1 and sys.argv[1] == "--check"
    files = [(EXPECTED, expressions())]
    if sys.version_info >= (3, 12):
        files.append((EXPECTED_312, lines_of(SINCE_312)))
    else:
        print(f"{EXPECTED_312.name}: left as it is, Python 3.12 or later writes it")
    if (3, 12) <= sys.version_info < (3, 14):
        files.append((EXPECTED_312_313, lines_of(IN_312_313)))
    else:
        print(f"{EXPECTED_312_313.name}: left as it is, Python 3.12 or 3.13 writes it")
    status = 0
    for path, exprs in files:
        found = [evaluate(e) for e in exprs]
        lines = ",\n".join(json.dumps(c, sort_keys=True) for c in found)
        text = f"[\n{lines}\n]\n"
        if not check:
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_text(text, encoding="utf-8", newline="\n")
            print(f"wrote {len(found)} cases to {path}")
        elif path.read_text(encoding="utf-8") != text:
            was = {c["expr"]: c for c in json.loads(path.read_text(encoding="utf-8"))}
            for c in found:
                if was.get(c["expr"]) != c:
                    print(f"  {c['expr']}\n    file: {was.get(c['expr'])}\n    now:  {c}")
            print(f"{path} is out of date: run python scripts/expr_golden.py")
            status = 1
        else:
            print(f"{path.name}: {len(found)} cases, up to date")
    return status


if __name__ == "__main__":
    sys.exit(main())
