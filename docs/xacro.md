# xacro in Robot Studio

Robot Studio expands xacro itself, in the browser and in the CLI, with no
Python and no ROS install. The implementation (`src/core/xacro/`) was
written from the xacro documentation and checked against the behaviour of
the official implementation:

- xacro wiki (ROS 2 / current): https://github.com/ros/xacro/wiki
- ROS 1 wiki page, still the most complete feature description: http://wiki.ros.org/xacro
- Official source used as the reference for edge cases: `xacro` 2.1.1 from
  PyPI (`xacro/__init__.py`, `xacro/substitution_args.py`,
  https://github.com/ros/xacro/tree/ros2), BSD licence.

Contents: [How it is verified](#how-it-is-verified) ·
[Supported](#supported) · [Expressions](#expressions) ·
[Reading YAML](#reading-yaml) · [Reading XML](#reading-xml) ·
[Which Python](#which-python) ·
[Not supported](#not-supported-honest-list) · [Limits](#limits) ·
[File resolution](#file-resolution)

## How it is verified

Three kinds of check, all run in CI against the real thing: robot
descriptions as a whole, small documents that each show one construct, and
expressions one by one.

### Robot descriptions

`tests/corpus/cases.json` lists the inputs (91 at v1.5.0). For each, the
official `xacro` 2.1.1 output (or error) is stored in `tests/corpus/golden/`.
CI installs xacro from PyPI, regenerates every golden and fails if one
changes (`python scripts/xacro_golden.py`), then compares Robot Studio's
output with the goldens (`tests/xacro-golden.test.js`).

Result at v1.5.0 (`node scripts/golden-report.js`), 91 inputs:

| Inputs                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | Outcome                                                                                                                                                                                                                                                                                                                                                                                              |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 52 that the official xacro expands: 14 feature fixtures (expressions, scopes, macros, conditionals, includes, arguments, `load_yaml`, YAML values, comprehensions, lambda, `%` formatting, string methods), 23 written from the xacro documentation (below), TurtleBot3 Burger / Waffle / Waffle Pi, the ROS URDF tutorial's `08-macroed.urdf.xacro`, ros2_control_demos RRBot (two argument sets), the bundled studio_mecanum model (two argument sets) and the builder's seven exports | 48 identical to the official output **byte for byte** (comments and layout included); 2 (studio_mecanum, two argument sets) identical except that a few numbers may differ by 1 ulp in the last digit, depending on the platform's `sin`/`cos`; 2 refused on purpose with a message that says why (complex numbers, and the order of a set's items: see [Not supported](#not-supported-honest-list)) |
| 39 that the official xacro rejects (undefined names, bad conditions, missing or unused blocks, circular properties, syntax errors, a missing or malformed YAML file, a comprehension that cannot unpack, a lambda called with too few arguments, a `%` format with too few or the wrong arguments, a brace inside an expression, a name used outside the macro that defines it, `$$` in front of anything but a brace or a parenthesis, a command inside a command, ...)                 | Robot Studio rejects all 39                                                                                                                                                                                                                                                                                                                                                                          |

**The documentation, section by section.** 32 of the inputs
(`tests/corpus/docs/`) follow the xacro documentation: one file for each
section (Introduction, Arguments vs. properties, Expression evaluation,
Available functions and symbols, Evaluation order, rospack commands,
Escaping `$`, Property blocks, Macros, Default parameter values, Scopes and
namespaces, Including files, Conditional blocks, Loops, Comment handling)
that uses what the section describes, and one for each thing a section says
cannot be done. 21 expand to the same bytes as the official output, 9 are
rejected by both, and 2 are the refusals above: the documentation lists
`python.complex` and `python.set`, and Robot Studio has no complex numbers
and does not show the order of a set's items.

The comparison is also canonical (`src/core/canonical.js`: element order,
names, attributes and text must match; comments and attribute order may
differ). Numbers may differ by up to 4 units in the last place, and the
report says when they do: the roller positions of studio_mecanum use
`sin`/`cos`, and Python on Linux (glibc) rounds `sin(4.18879...)` one bit
differently from the JavaScript engine (V8 uses fdlibm), e.g.
`-0.027712812921102028` vs `-0.02771281292110203`. Every other successful
case is byte-identical, which the test also asserts.

The goldens are generated on Linux, as in CI. Regenerating them on Windows
gives the Windows C library's rounding for those numbers, so four goldens
(the two of studio_mecanum and two of the builder's mecanum exports) come
out changed there.

### Small documents

A robot description is well-formed XML written by someone who knows xacro.
What happens at the edges (a file that is almost XML, a name in another
script, a parameter list with a stray character) no such file shows, so
`scripts/doc_golden.py` gives 1,936 small documents to the official xacro,
one file each, and stores the text it writes or the type of the exception
(`tests/fixtures/doc/`). They cover:

- the XML itself: the declaration, processing instructions, the DOCTYPE,
  namespaces, comments, CDATA, tags, attributes, references and names in
  every script;
- what xacro takes for a name or a value: macro parameters,
  `xacro:attribute`, `xacro:element`, the names of properties and
  arguments, the white space and the scope of `$(eval ...)`;
- how the result is written: quotes, tabs and line breaks, text next to
  elements, what stands before and after the root;
- four well-formed documents with one to three random changes, 1,000 times
  over, most of which are no XML any more.

`tests/doc-golden.test.js` expands the same documents and requires the same
text, to the byte, or a failure of the same kind:

| Documents                                                                                                                   | Outcome                                                                                                                                                                                                                                    |
| --------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 616 that the official xacro expands                                                                                         | 606 give the same text byte for byte; 10 are refused on purpose, each pinned by its reason: a DOCTYPE with an internal subset (4), an entity that only an external DTD could declare (3), a set written in braces inside `$(eval ...)` (3) |
| 1,320 that the official xacro does not: 1,206 that are no XML to its reader (expat), the rest errors of xacro and of Python | all 1,320 fail here too, and for a reason of the same kind: what is no XML there is no XML here                                                                                                                                            |

11 of the documents are read in another way by Python since 3.12, 14 are
written in another way since 3.13, and 51 have an XML declaration whose
version only an older expat takes (see [Which Python](#which-python)).
They are in files of their own, and CI checks the fixture with Python 3.12
and 3.13, both with expat 2.9.0.

### Expressions, one by one

A document only shows what its expressions happen to use, so each part of
the evaluator also has a list of cases with the reference's answer for every
one. CI regenerates each list with the reference and fails if a file
changes; the test suite requires the same value from Robot Studio, or an
exception of the same type.

| What                                                                                                                                                                                        | Reference                                            | Cases (script)                                                                                                                                                         | Result                                                                                                        |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| Expressions: operators, numbers, text, lists, tuples, dicts, sets, ranges, slices, every builtin and method, comprehensions, lambdas, white space and comments, names in any script, errors | the official xacro's own `eval_text()`               | 2,478 written by hand (`scripts/expr_golden.py`): 2,351 that Python 3.11 to 3.14 answer alike, 102 whose answer changed in Python 3.12, 25 that 3.14 changed once more | 2,368 identical; 110 documented refusals, each pinned by its reason and number in `tests/expr-golden.test.js` |
| `%` formatting                                                                                                                                                                              | Python                                               | 2,000 random (`scripts/percent_golden.py`)                                                                                                                             | all identical                                                                                                 |
| `str.format` and `str.format_map`                                                                                                                                                           | Python                                               | 4,000 random (`scripts/format_golden.py`): 2,375 values and 1,625 exceptions                                                                                           | all identical                                                                                                 |
| The methods of `str` and `tuple`                                                                                                                                                            | Python                                               | 5,265 calls on 35 strings (`scripts/str_golden.py`)                                                                                                                    | 5,167 identical; 98 documented refusals, all for text that is not ASCII                                       |
| YAML read by `xacro.load_yaml()`                                                                                                                                                            | PyYAML 6.0.4 `safe_load`                             | 129 named documents (93 accepted, 36 rejected) and 2,230 short ones (945 accepted, 1,285 rejected) (`scripts/yaml_golden.py`)                                          | all identical                                                                                                 |
| YAML merge keys (`<<`)                                                                                                                                                                      | PyYAML 6.0.4 and 6.0.3, which do not read them alike | 213 documents                                                                                                                                                          | 171 read as both read them, 6 rejected as both reject them, 36 refused because the two differ                 |
| The characters of an XML name                                                                                                                                                               | expat                                                | every character of the basic plane, asked of expat one by one (`scripts/xml_names.py`)                                                                                 | the reader's tables (`src/core/xacro/xmlnames.js`) are the ones expat gives                                   |

Outside the repository's tests, before 1.5.0 was released:

- About 1,016,000 generated expressions (every builtin and method with
  arguments of every type, operators between values of every type), 24,500
  generated documents and 20,500 generated YAML documents were compared
  with the official xacro and PyYAML on Python 3.11, and run again on the
  code that was released: every difference that is left belongs to an
  entry under [Which Python](#which-python) or
  [Not supported](#not-supported-honest-list).
- While the evaluator was written, 324,000 random, mostly well-typed
  expressions were compared with the official xacro on Python 3.11, 3.13
  and 3.14. The differences that were found became fixes and cases of the
  lists above.
- While `str.format` was written, 200,000 further random calls gave no
  difference from Python 3.11; 120,000 further `%` formats gave none when
  1.3.0 was released.
- After the YAML reader was rewritten, 180,000 random documents gave no
  value that differs from PyYAML 6.0.4 or 6.0.3.
- All 17 robot types of `Universal_Robots_ROS2_Description` (branch
  `humble`, commit `b8de82c`) expand to the same bytes as the official
  xacro 2.1.1 (490 elements for the UR5e, five YAML files each).

This is a corpus of 91 inputs and lists of cases, not a proof. Robot
descriptions in the wild may use something they do not cover; please open
an issue with the input and the official output if you find a difference.

## Supported

| Feature                                        | Notes                                                                                                                                                                                                                                                                                                                                                                            |
| ---------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `xacro:property` with `value`                  | Lazy evaluation by default (evaluated at first use, in its own scope), literal typing as xacro does (`"0.1"` is a float, `"3"` an int, `"true"` a bool, `'quoted'` a string, `"1_0"` stays text). A name is a Python identifier, in any script (`größe`)                                                                                                                         |
| Property blocks                                | `<xacro:property name="b">...</xacro:property>` inserted with `xacro:insert_block`                                                                                                                                                                                                                                                                                               |
| Property attributes                            | `default`, `remove`, `scope="parent"` / `"global"`, `lazy_eval="false"`, computed names (`name="${prefix}_r"`)                                                                                                                                                                                                                                                                   |
| `xacro:arg`, `$(arg x)`                        | Defaults, overrides from the CLI (`--arg x=1` or `x:=1`) or the app's argument form; args are global and set in document order, as in xacro                                                                                                                                                                                                                                      |
| `xacro:macro`                                  | Parameters with `:=` or `=` defaults (evaluated at call time), `^` and <code>^&#124;default</code> inheritance from the calling scope, `*block` and `**block` parameters, nested and local macros, recursion, redefinition, typed parameters                                                                                                                                     |
| `xacro:insert_block`                           | For block parameters and block properties                                                                                                                                                                                                                                                                                                                                        |
| `xacro:if`, `xacro:unless`                     | xacro's rules: `true`/`True`/`false`/`False`, integer strings, or any `${}` value by Python truthiness; anything else is an error, as in xacro (including `"1.0"`)                                                                                                                                                                                                               |
| `xacro:include`                                | Relative to the including file, `$(find pkg)`, `ns="name"` namespaces (`${name.prop}`, `<xacro:name.macro/>`), glob patterns (`*`, `?`, `[...]`), `optional="true"`                                                                                                                                                                                                              |
| `xacro:element`, `xacro:attribute`             | Dynamic element and attribute names. The name and the value must be text, as for the official xacro: `value="${str(n)}"` for a number                                                                                                                                                                                                                                            |
| `xacro:call`                                   | `<xacro:call macro="${name}" .../>`                                                                                                                                                                                                                                                                                                                                              |
| `xacro:targetNamespace`, `xacro:eval-comments` | As in xacro                                                                                                                                                                                                                                                                                                                                                                      |
| `${...}` expressions                           | Python expressions, evaluated by our own parser and evaluator (no `eval`, no `Function`): see [Expressions](#expressions)                                                                                                                                                                                                                                                        |
| `$(...)` substitutions                         | `$(arg)`, `$(find)`, `$(env)` and `$(optenv)` (the CLI reads the shell environment like xacro; the web app has none, so there `$(env X)` fails and `$(optenv X d)` gives `d`), `$(eval ...)`, `$(cwd)` (the working directory in `robot-studio xacro`, `/` elsewhere), `$(dirname)`; `$$` escapes. As in xacro, a `$(...)` ends at the first `)`, so `$(eval ...)` holds no call |
| What stands around the robot                   | The XML declaration, processing instructions, the DOCTYPE and the comments before and after the root element are kept and written as the official xacro writes them: see [Reading XML](#reading-xml)                                                                                                                                                                             |
| Errors                                         | file:line of the element being processed, plus "when instantiating macro" and "included from" lines, like xacro's own trace (a trace of hundreds of calls keeps its two ends)                                                                                                                                                                                                    |
| Warnings                                       | Unknown attributes on directives, redefined globals, deprecated direct calls, ignored include children, unmatched globs, a namespace that an included file declares otherwise                                                                                                                                                                                                    |

## Expressions

What stands between `${` and `}` is a Python expression. The official xacro
gives it to Python's `eval`; Robot Studio reads and evaluates it itself and
aims to give the same value, printed the same way, or to fail where Python
fails. Where it does neither, the list is under
[Not supported](#not-supported-honest-list).

**Syntax.** Numbers (ints of any size, floats, hexadecimal, octal and
binary, `1_000`), strings with Python's escapes, `True False None`, lists,
tuples, `dict(...)`, indexing and slicing with a step, every arithmetic,
bitwise, comparison and Boolean operator (chained comparisons, `in`,
`not in`, `is`, `is not`), `a if c else b`, `lambda` with defaults and
keyword arguments, list and dict comprehensions and generator expressions
(nested `for`s, conditions, unpacking `for a, (b, c) in`), calls with
positional and keyword arguments. A brace cannot be written (xacro ends
the expression at the first `}`), so there is no dict or set literal:
`dict(a=1)` and `python.set([1, 2])` make them.

**Layout** is read as Python's tokenizer reads it. An expression may run
over several lines inside brackets, or with a backslash at the end of a
line (written `&#10;` in an attribute, where XML turns a line break into a
space); `# ...` is a comment to the end of the line; spaces, tabs and form
feeds separate tokens, and no other white space does. A line break outside
brackets ends the expression, and a first token that is indented after a
comment line is an `IndentationError`, as in Python.

**Names** are Python's identifiers: letters of any script, digits and
`_` (`größe`, `длина`, `長さ`), read in the NFKC form as Python reads them,
so that a name typed with a ligature or a full-width letter is the name
without it. Which characters are letters follows the Unicode version of the
JavaScript engine, which may be newer than Python's.

**Numbers behave as Python's.** `6/3` is `2.0`, `7//2` is `3`, `-7%3` is
`2`, `2**100` is exact, `round(2.5)` is `2` and `round(2.675, 2)` is
`2.67`, `0.1 + 0.2` prints as `0.30000000000000004`, and a float prints
with Python's shortest form (`1e-05`, `2.0`, `1e+16`).

**What is there by name.**

| Where              | Names                                                                                                                                                                                                                                                                                                                                              |
| ------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Bare               | `True False None`, `list dict map len str float int bool min max round`, `sorted` and `range` (with xacro's deprecation warning), every `math` name below, `load_yaml abs_filename dotify` (deprecated, with xacro's warning) and the three namespaces `python math xacro`                                                                         |
| `python.`          | `abs all any bool complex dict divmod enumerate filter float frozenset hash int isinstance issubclass len list map max min ord range repr reversed round set slice sorted str sum tuple type vars zip`, and `True False`: the 36 names of the official xacro (`complex` and `vars` are there to say that they are refused)                         |
| `math.` (and bare) | `pi e tau inf nan`, `sin cos tan asin acos atan atan2 sinh cosh tanh asinh acosh atanh sqrt cbrt exp expm1 log log10 log2 log1p pow fabs floor ceil trunc fmod copysign hypot degrees radians isclose isnan isinf isfinite factorial gcd`: 42 of the 61 of Python 3.12 (the other 19 are listed under [Not supported](#not-supported-honest-list)) |
| `xacro.`           | `load_yaml` ([Reading YAML](#reading-yaml)), `arg tokenize dotify message warning error fatal print_location abs_filename`: all ten                                                                                                                                                                                                                |

**Methods.**

| Type               | Methods                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| ------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `str`              | `capitalize casefold center count endswith expandtabs find format format_map index isalnum isalpha isascii isdecimal isdigit isidentifier islower isnumeric isprintable isspace istitle isupper join ljust lower lstrip partition removeprefix removesuffix replace rfind rindex rjust rpartition rsplit rstrip split splitlines startswith strip swapcase title upper zfill`: 44 of Python's 47, with every argument Python takes (`start` and `end` of `find`, `count`, `startswith` and their relatives, a tuple of prefixes, `maxsplit`, a fill character) |
| `list`             | `append clear copy count extend index insert pop remove reverse sort`: all                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `tuple`            | `count index`: all                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `dict`             | `clear copy fromkeys get items keys pop popitem setdefault update values`: all. Keys keep their order; `keys()` and `items()` take `&`, <code>&#124;</code>, `-`, `^`, the comparisons and `isdisjoint` as sets do, and `values()` takes none of them, as in Python                                                                                                                                                                                                                                                                                            |
| `set`, `frozenset` | `add clear copy difference difference_update discard intersection intersection_update isdisjoint issubset issuperset pop remove symmetric_difference symmetric_difference_update union update`: all, with `&`, <code>&#124;</code>, `-`, `^` and the comparisons                                                                                                                                                                                                                                                                                               |
| `int`, `bool`      | `bit_length conjugate is_integer` and `real imag numerator denominator`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `float`            | `is_integer conjugate` and `real imag`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `range`            | `count index` and `start stop step`; a range has a length, takes `in`, an index and a slice, and equals a range of the same numbers                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `slice`            | `start stop step`; a slice indexes a sequence, is a key of a dict, and is ordered as the tuple of its three parts                                                                                                                                                                                                                                                                                                                                                                                                                                              |

A method can be taken from its type and given the value
(`str.upper('a')`, `python.sorted(names, key=str.lower)`), and the
builtins take their arguments as Python does: `int('ff', 16)`,
`str(x)`, `python.zip(a, b, strict=True)`, `math.isclose(a, b, rel_tol=1e-6)`,
`python.round(x, 3)`.

**Formatting.** Both of Python's ways work as Python does them:

- `'%s_link_%02d' % (prefix, i)`, `'%.4f' % x`: flags, width, precision,
  `*`, `%(key)s`, every conversion.
- `str.format` and `str.format_map`: positional, numbered and named
  fields, `{0[key]}` and `{0.attr}`, `!r`, `!s`, `!a`, and the whole
  format specification (`fill`, `<>^=`, sign, `z`, `#`, `0`, width,
  `,` and `_` grouping, precision, and the types
  `b c d e E f F g G n o s x X %`), with a field inside a specification
  (`{:{width}.{precision}f}`).
  xacro ends `${...}` at the first `}`, so a template cannot be written
  inside an expression. It comes from a property or a YAML file:

  ```xml
  <xacro:property name="name_of" value="{}_link_{:02d}"/>
  <link name="${name_of.format(prefix, i)}"/>
  ```

**Sets** exist for what they are good at: `python.len(python.set(names))`
to count what is distinct, `in`, the operators, `python.sorted(s)`. The
order in which Python walks through a set follows from its hash table and,
for text, changes from one run to the next, so anything that would show
that order for a set of more than one item (`str(s)`, `list(s)`, a
comprehension over it, `s.pop()`) stops with a message that says to sort
first.

## Reading YAML

`xacro.load_yaml('file.yaml')` reads joint limits, calibration, kinematics
and similar parameters, as descriptions such as Universal Robots'
`ur_description` do. The path is relative to the file that calls it, or
absolute (`$(find pkg)/config/x.yaml`). The file is listed with the model's
other files, and the deprecated bare `load_yaml()` works with xacro's warning.

The official xacro reads YAML with PyYAML, so Robot Studio's reader
(`src/core/yaml.js`, no dependency) follows PyYAML's rules, including the
ones that surprise:

| In the file                                                                | Value in `${}`                                                                                    |
| -------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| `yes` `no` `on` `off` `true` `false`, in the three spellings `yes Yes YES` | `True` / `False` (YAML 1.1)                                                                       |
| `1e-3`, `1.5e3`                                                            | text: a float needs a dot and a signed exponent (`1.0e-3`, `1.5e+3`)                              |
| `017`, `0x1F`, `0b101`, `1_000`, `1:30`                                    | `15`, `31`, `5`, `1000`, `90`; `0o17` is text                                                     |
| `~`, `null`, nothing                                                       | `None`                                                                                            |
| `.inf`, `-.INF`, `.NaN`                                                    | `inf`, `-inf`, `nan`                                                                              |
| `2024-05-01`, `2024-05-01T10:00:00Z`                                       | the text Python prints for the date PyYAML makes of it: `2024-05-01`, `2024-05-01 10:00:00+00:00` |
| a mapping                                                                  | a dict whose keys are also attributes: `cfg.limits.upper`                                         |
| `<<: *defaults`                                                            | the merged mapping; the entry's own keys win                                                      |
| `!degrees 90`, `!radians pi/2`                                             | radians; the text is an expression                                                                |
| `!millimeters 850`, `!inches 2`, `!foot 1`, `!meters 1`                    | metres                                                                                            |
| `!!str 1`, `!!int '7'`, `!!float 1`, `!!bool yes`, `!!null ''`, a bare `!` | what PyYAML's constructor for the tag makes of the text                                           |

Literal (`|`) and folded (`>`) scalars keep
or drop their line breaks as PyYAML does, also in a file whose last line
has no line break, and a carriage return alone ends a line. A key follows
Python's rule for the keys of a dict: `1`, `1.0` and `true` are one key.
A tab is white space only where PyYAML takes it for that (inside a quoted
or a block scalar and in a comment), and control characters are refused as
PyYAML refuses them.

**Which PyYAML.** The official xacro uses whichever PyYAML is installed,
and PyYAML 6.0.4 changed how a merge is read. When two of the merged
mappings hold the same key, PyYAML 6.0.3 and 6.0.4 often give
it different values: which of the two wins depends on whether they stand
in a list (`<<: [*a, *b]`) or under two `<<` keys, and in 6.0.4 also on
whether the key is one character long. Robot Studio works out both. Where
the two give the same keys and values, which includes every merge that takes
each key from one place, the mapping is that one; where they do not, the
document is refused with the key and the line, and the message says to
write the key in the mapping itself.

The order of the keys is that of 6.0.4. PyYAML 6.0.3, the release before
it, takes a list of merged mappings from its end, so for `<<: [*a, *b]` it
gives the keys of `b` before those of `a`. That shows only when the mapping
is printed or walked through. Only 6.0.3 and 6.0.4 were compared; a ROS 2
installation has the PyYAML of its Ubuntu release, which is older than
both and was not measured.

How this is checked:

- 129 named documents (93 accepted, 36 rejected) in `tests/fixtures/yaml/`:
  `cases.txt`, and `exact.json` for the ones whose every character matters
  (tabs, carriage returns, a file without a last line break, control
  characters); 2,230 short documents without a name (`probes.json`): every
  plain scalar that could be a number, a bool, a date or text, with white
  space, tags, quotes, keys and flow collections around it; and 213
  documents with merge keys (`merges.json`). `scripts/yaml_golden.py`
  writes what PyYAML returns for each, with the type of every value, and
  `tests/yaml.test.js` requires the same values and the same rejections.
  CI regenerates the files with the pinned PyYAML and fails if one differs.
- `tests/corpus/features/load_yaml.xacro`,
  `tests/corpus/features/yaml_values.xacro` and
  `tests/corpus/docs/load_yaml.xacro` go through the official xacro like
  every other corpus case; Robot Studio's output is identical byte for byte.

## Reading XML

The official xacro reads its files with expat and writes the result with
Python's minidom. Robot Studio has a reader and a writer of its own
(`src/core/xacro/dom.js`, `serialize.js`), and both follow the official
pair: a file that expat refuses is refused here, and what stays in the
output is written as minidom writes it.

**A xacro file must be well-formed XML with namespaces**, as for the
official xacro. In particular:

- Every prefix must be declared. A file that uses `xacro:` without
  `xmlns:xacro="http://www.ros.org/wiki/xacro"` on its root element is an
  error ("unbound prefix"), and the message says what to add.
- A prefix cannot be declared for an empty namespace (`xmlns:a=""`), the
  prefixes `xml` and `xmlns` and their namespaces are reserved, and a
  namespace cannot hold a space.
- Two attributes are the same one when their names are, or when their
  prefixes stand for the same namespace and the rest is the same.
- A name has at most one colon, and none at its ends. Which characters a
  name may hold is asked of expat itself: the letters, digits and marks of
  XML 1.0 before its fifth edition, in any script of the basic plane.
- The XML declaration stands at the very start or not at all, with
  `version`, `encoding` and `standalone` in that order. The version is
  `1.` and digits (`1.0`, `1.1`), as XML writes it; which one changes
  nothing. The encoding it names is not used: xacro opens a file as text,
  UTF-8 where ROS runs.
- `--` inside a comment, `]]>` in text, `<` in an attribute value, a
  second attribute of the same name, a character that XML does not allow
  (most control characters, U+FFFE, U+FFFF), written out or as a reference
  such as `&#1;`, and an entity that is not one of XML's five are errors.

**What is kept.** Processing instructions, anywhere in the file, the
DOCTYPE, and the comments before and after the root element are written to
the output as the official xacro writes them (the DOCTYPE on two lines,
with its system identifier in single quotes, as minidom does it). An empty
CDATA section leaves nothing, and the text on its two sides is one text.

**A plain URDF is read leniently.** A URDF also goes to parsers that check
less (a comment with `--` in it, a prefix that nothing declares, a
declaration after a comment), and hand-written files rely on that. A file
with no xacro in it that a strict reader refuses is therefore still opened,
the way Robot Studio read it before 1.5.0, with a warning
(`xml-not-well-formed`) that names the first thing a strict reader stops
on and its line. What is no XML to the lenient reading either (a tag that
is not closed, an attribute without quotes) is an error as before.

## Which Python

The official xacro's answer is Python's, and Python changes. Robot Studio
follows **Python 3.12**, which is what CI compares it with and what
ROS 2 Jazzy runs on, and for the written output Python 3.13. Where the
versions answer differently:

| What                                                                                         | Python 3.11 and earlier (ROS 2 Humble: 3.10)                                                             | Python 3.12                                                                     | Python 3.13 and 3.14                         | Robot Studio              |
| -------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------- | -------------------------------------------- | ------------------------- |
| `python.sum([0.1] * 10)`                                                                     | `0.9999999999999999`: one addition after the other                                                       | `1.0`: what each addition of two floats rounds off is kept and added at the end | `1.0`                                        | `1.0`                     |
| `python.sum([1e16, 1, -1e16])`, an int among the floats                                      | `0.0`                                                                                                    | `0.0`: the int is added as it is, and what that rounds off is lost              | `0.0` in 3.13; `1.0` in 3.14, which keeps it | `0.0`                     |
| `dict(a=1)[1:2]`, a slice as a key                                                           | `TypeError`                                                                                              | `KeyError`: a slice is a key like any other                                     | `KeyError`                                   | `KeyError`                |
| `(1).is_integer()`                                                                           | `AttributeError`                                                                                         | `True`                                                                          | `True`                                       | `True`                    |
| `python.sorted(xs, reverse=None)`, `s.splitlines(2**70)`: a flag that is no small int        | `TypeError`, `OverflowError`                                                                             | a flag is anything that is true or false                                        | as 3.12                                      | as 3.12                   |
| `python.set([1]).issubset([1, []])`                                                          | `TypeError`: every item is hashed                                                                        | `True`: the walk stops once nothing is missing                                  | `True`                                       | `True`                    |
| `$(eval [v * x for v in [1, 2]])`, a comprehension in `$(eval ...)` that names an argument   | `NameError`: the comprehension is a function of its own, which does not see the names `eval()` was given | the list: a comprehension is part of the expression that holds it               | the list                                     | the list                  |
| `python.sorted([nan, 3.0, 1.0, 2.0])`                                                        | `[nan, 1.0, 2.0, 3.0]`                                                                                   | `[nan, 1.0, 2.0, 3.0]`                                                          | `[1.0, nan, 2.0, 3.0]`                       | refused (below)           |
| A `"` in text, and a tab or a line break in the value of an attribute, in the written output | `&quot;`; the tab or line break as it is, which reads back as a space                                    | as 3.11                                                                         | `"`; `&#9;`, `&#10;`, `&#13;`                | as 3.13                   |
| `math.sumprod`, `math.fma`                                                                   | neither                                                                                                  | `sumprod`                                                                       | both                                         | neither                   |
| `math.cbrt`, `math.exp2`, the `z` of a format specification                                  | not before 3.11                                                                                          | there                                                                           | there                                        | `cbrt` and `z`; no `exp2` |

The lists of cases are made so that every Python from 3.11 to 3.14 gives
the same files as CI: an expression or a document whose answer depends on
the version is in a file of its own (`python312.json`,
`python312-313.json`, `python313.json`), which only the versions that
agree with it write and check.

**Which expat.** Python reads XML with the expat it was built with, and
expat changed too: its newer releases check that the version of an XML
declaration is `1.` and digits, as XML writes it. Measured: expat 2.8.5
and 2.9.0 refuse `<?xml version="2.0"?>` and `<?xml version=""?>`; expat
2.6.0 to 2.8.1 take any value there. Robot Studio refuses them, as the
newer expat does, which is the one in CI (2.9.0). An official xacro on a
Python with an older expat expands such a file; the 51 documents that show
it are in `declaration.json`, which only an expat that checks writes.

## Not supported (honest list)

Whatever is not supported stops with an error that names it. Nothing below
gives a value that differs from xacro's without saying so, except where a
line says "differs".

**Refused although Python evaluates it:**

- **Complex numbers**: `python.complex(1, 2)`, `1j`, and a result that
  would be one (`(-8) ** (1 / 3)`).
- **The order of a set's items**, for a set of more than one item:
  `str(s)`, `list(s)`, `tuple(s)`, a comprehension or `join` over it,
  `s.pop()`, and a set that <code>keys() &#124; other</code> makes. Use
  `python.sorted(s)`.
- **`nan` where Python goes by which object it is, or by which pairs it
  compares**: `nan` as a key of a dict, an item of a set or an item that is
  compared (`nan in [nan]`, `[nan] == [nan]`), `nan is nan`, and sorting
  values of which one is `nan` (where it ends up differs between Python
  3.12 and 3.13). `nan == nan`, `math.isnan`, `min` and `max` work as in
  Python. The same goes for sorting sets of which neither holds the other.
- **`hash()` of anything but a number, a bool or a tuple of those**: the
  hash of text changes from one run of Python to the next. For the same
  reason the values of a dict (`d.values()`) are no key and no item of a
  set.
- **`python.vars()`** and **`type()` with three arguments** (which makes a
  class).
- **A namespace used as the dict it is in xacro.** `math`, `python`,
  `xacro` and the namespace of an include are dicts there, so that
  `python.len(math)`, `'pi' in math`, `math['pi']`, `math.keys()`, a loop
  over one and `str(math)` (the text of every name it holds) all work.
  Here a namespace gives its names by attribute and nothing else:
  `math.pi`, `xacro.load_yaml(...)`, `${ns.prop}`.
- **Syntax outside the subset**:
  - f-strings, bytes (`b'...'`), triple-quoted strings, `...`, the walrus
    operator `:=` and the `@` operator. An f-string cannot be used in xacro
    anyway: a replacement field needs a brace.
  - Starred arguments, parameters and items: `f(*args)`, `dict(**d)`,
    `[*a, 1]`, `lambda *a: a`, `lambda *, key: key`, `for first, *rest in`.
  - Positional-only parameters: the `/` in `lambda x, /: x`.
  - A comprehension that assigns to an item or an attribute
    (`[0 for d['k'] in xs]`): its `for` can only name variables.
  - A number with a keyword right behind it (`1if x else 2`, `0x1for`),
    which Python reads with a `SyntaxWarning` and has announced it will
    refuse.
  - A set written in braces in `$(eval ...)`, the one place where a brace
    can stand: `$(eval {1, 2})`. A dict in braces works there.
  - A name that is a keyword in another spelling: `Ｔrue` with a
    full-width letter, which Python reads as `True`.
- **Python's own builtins in `$(eval ...)`.** The official xacro gives
  `$(eval ...)` to `eval()` with xacro's names, and `eval()` adds every
  builtin of Python to them, `open` and `__import__` included (xacro
  refuses a double underscore in the text, and a call cannot be written,
  so little can be done with them). Here `$(eval ...)` sees xacro's names
  and nothing else: `$(eval open)` is an undefined name.
- **Case rules and character classes of text that is not ASCII**:
  `capitalize`, `title`, `swapcase`, `casefold` and the `is...` tests
  (`isdigit`, `isalpha`, `isspace`, ...) need Unicode tables this evaluator
  does not carry, so on text with a character outside ASCII they stop with
  a message instead of guessing (`'é'.capitalize()`). `upper`, `lower`,
  `isascii` and every method that does not depend on a character's class
  (`zfill`, `split`, `replace`, `partition`, ...) work on any text, and so
  do `int('٣')` and `float('٣.٥')`. A digit that is not `0` to `9` is
  refused in a format specification.
- **Half of a surrogate pair** (`'\ud83d'`, `'%c' % 0xD800`, `{:c}`, a
  `\uD83D` escape in YAML): to Python it is a character of its own, here it
  would join the half next to it.
- **A name that starts with two underscores**, anywhere: xacro refuses
  such a name in the expression itself; Robot Studio also refuses it inside
  a lambda and as an attribute in a format template (`'{0.__class__}'`),
  where xacro lets it through.
- **Comparing a method of a value with itself** (`s.upper == s.upper`),
  which Python decides by the object it belongs to.
- **`xacro.tokenize()` with a backslash among the separators, or a `]`
  that is not the first of them**: xacro puts the separators into a
  regular expression as they are, and Python and JavaScript read those two
  differently.
- **Methods and attributes that are missing**: `str.encode`,
  `str.translate`, `str.maketrans`; `int.bit_count`, `as_integer_ratio`,
  `to_bytes`, `from_bytes`; `float.hex`, `fromhex`, `as_integer_ratio`;
  `slice.indices`; the `mapping` of a dict's views; a method taken from
  `bool` or `range` instead of from a value (`python.bool.bit_length(True)`),
  and an attribute taken from a type (`int.real`); a union of types
  (<code>int &#124; None</code>).
- **`math` functions that are missing** (19 of the 61 of Python 3.12):
  `comb dist erf erfc exp2 frexp fsum gamma isqrt lcm ldexp lgamma modf`
  `nextafter perm prod remainder sumprod ulp`.

**Differs, in how a value prints and not in what it is:**

- **`map`, `filter`, `zip`, `enumerate`, `reversed` and a generator
  expression are evaluated at once** and are lists. As the argument of
  `list`, `sum`, `max`, `sorted`, `' '.join` and so on, the usual form, the
  result is identical. What shows the difference: `str(python.map(f, xs))`
  gives the list where Python gives `<map object at 0x...>`;
  `python.type()` of one says `list`; one can be indexed, added to a list
  and walked through twice, where Python refuses the first two and finds
  it empty the second time; and every item is computed, also the ones
  that `any`, `all` or `zip` would never have asked for (an error in one of
  those is raised here and not in Python).
- **A function prints without an address**: `<function <lambda>>` where
  Python gives `<function <lambda> at 0x7f...>`, which differs from one run
  to the next there too. A lambda made inside another prints the same
  way, where Python names the outer one as well, and the functions of the
  `xacro` namespace print as `<built-in function load_yaml>`.
- **`is` between numbers and between pieces of text compares their
  values.** Python compares which object they are, which for equal numbers
  depends on how each was made (`(2 ** 100) is (2 ** 100)` is `False`
  there and `True` here) and is a `SyntaxWarning` when one side is
  written out. Lists, dicts and sets are one object or two as in Python.
- **The last digit of the functions of `math` and of a power that is not
  exact.** Ints are exact, and `+ - * / // %`, `round`, `sum`, `fmod`,
  `hypot`, `sqrt` and the printing of a float are the same to the last
  digit. `sin cos exp log` and their relatives, and a power with a result
  that is not exact, use the JavaScript engine's functions, which may
  differ from the C library in the last digit for some inputs (as C
  libraries differ from one another): `math.log(3)` is
  `1.0986122886681098` in Python on Windows and `1.0986122886681096` here.

**YAML read by `xacro.load_yaml()`.** PyYAML reads these; here they stop
with the file and the line, and nothing is guessed:

- the `%TAG` directive and a tag written out between `!<` and `>`;
- explicit keys (`? key`), quoted scalars that span lines, `key: value`
  pairs written directly inside `[ ]` (write `[{key: value}]`);
- an anchor, an alias or a tag on a mapping key, a date or `-0.0` as a
  key;
- the `!!binary`, `!!timestamp`, `!!set`, `!!omap` and `!!pairs` tags;
- a merge on which PyYAML's releases differ (above);
- the three line breaks that only YAML knows (U+0085, U+2028, U+2029), and
  half of a surrogate pair in an escape.

Differs: a date is text here (the text Python prints for it), where it is
a `datetime` object to PyYAML, so `${cfg.date}` is the same and
`${cfg.date.year}` is an error. The keys of a mapping that merges a list
(`<<: [*a, *b]`) come in the order of PyYAML 6.0.4, which is not the order
of the releases before it (above).

**XML:**

- **A DOCTYPE with an internal subset** (`<!DOCTYPE robot [ ... ]>`),
  which may declare entities: expat reads it, Robot Studio refuses it.
- **An entity that nothing declares, in a file with an external DOCTYPE**:
  expat leaves it out without a word, since the DTD that it does not read
  might declare it. Here it is an error.
- **A file that is not UTF-8** is read with U+FFFD in place of each byte
  that is no UTF-8, where the official xacro stops with a
  `UnicodeDecodeError`.

**Other differences:**

- **`$(dirname)`**: the PyPI xacro 2.1.1 fails on it ("Cannot substitute
  $(dirname), no file/directory information available"); Robot Studio
  returns the folder of the current file, as the wiki documents.
- **`xacro:attribute` and `xacro:element` with a value or a name that is
  not text** (`value="${1.5}"`): the official xacro stops with a Python
  error and no message of its own when it writes the document. Robot
  Studio stops when it meets the value, and says to make it text
  (`${str(1.5)}`). A value that is false to Python (`${0}`, `${None}`,
  `${[]}`) is written as an empty attribute by both.
- **A macro whose `params` holds white space and nothing else**: the
  official xacro stops with an `IndexError`; Robot Studio stops with a
  message that says to leave `params` out. A property whose `name` is an
  expression that gives a number (`name="${1}"`) is a `TypeError` there
  and "Property names must be valid python identifiers" here.
- **Comment removal before directives** follows xacro's rule for the
  common cases (comments directly above a property, macro, include, arg,
  `if`/`unless` or macro call are dropped) but not its exact handling of
  blank-line markers; comments never affect the robot model.
- **`--deps`, `--root-dir`, `-q/-v`** and other options of the xacro
  command are not offered by `robot-studio xacro`.

## Limits

A xacro file is a program, and the web app runs the files it is given. So
that a file cannot freeze the page or exhaust its memory, by mistake or on
purpose, everything that costs time or memory is counted, and a document
that goes over a limit stops with an error that names the limit. The
limits are far above what a robot description needs: the largest model of
the corpus takes 51,620 steps and a Universal Robots arm with its five YAML
files about 159,000, of the 50,000,000 a document may take.

| What                                                                                                  | Robot Studio                                                                       | The official xacro (Python 3.12, measured)                                             |
| ----------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------- |
| Work of one expression                                                                                | 10,000,000 steps (about three seconds at worst on a laptop)                        | none: runs until it is done or memory is out                                           |
| Work of one document                                                                                  | 50,000,000 steps; the result of `expandXacro()` says how many were taken (`steps`) | none                                                                                   |
| Characters in one string                                                                              | 5,000,000                                                                          | memory                                                                                 |
| Items in one list, tuple, dict or set, and numbers in one `range`                                     | 1,000,000                                                                          | memory                                                                                 |
| Size of one int                                                                                       | 100,000 bits (about 30,000 digits)                                                 | memory; 4,300 digits when written as text or read from it, which is the limit here too |
| Width and precision of a format                                                                       | 100,000                                                                            | memory                                                                                 |
| Elements the expansion makes (a macro call, a condition and a block count too)                        | 1,000,000                                                                          | memory                                                                                 |
| Characters of attribute values and text in the result                                                 | 50,000,000                                                                         | memory                                                                                 |
| Elements inside one another, inside the robot element                                                 | 999                                                                                | 990                                                                                    |
| `xacro:if` inside one another                                                                         | 998                                                                                | 988                                                                                    |
| A macro that calls itself                                                                             | 249 deep (199 when each call is inside an element)                                 | 247 (197)                                                                              |
| Includes inside one another                                                                           | 331                                                                                | 491                                                                                    |
| Properties that wait for one another's value                                                          | 199                                                                                | 164                                                                                    |
| A lambda that calls itself                                                                            | 198 deep                                                                           | 986                                                                                    |
| Brackets inside one another in an expression                                                          | 200                                                                                | 200                                                                                    |
| A list, tuple or dict inside another, when it is printed or compared (building one has no such limit) | 199                                                                                | 1,500 and more (990 on Python 3.11)                                                    |
| Operators that take one value and stand in a row (`- - - x`, `not not x`), and `a if b else` repeated | 399                                                                                | about 3,000                                                                            |
| Operators between values, and methods, in a row (`1 + 1 + ...`, `s.strip().strip()...`)               | as long as the limits above allow                                                  | about 3,000 and 1,500                                                                  |
| YAML: mappings and sequences inside one another                                                       | 199                                                                                | 480                                                                                    |

Python stops at 1,000 calls inside one another, and how many of those one
level of a document takes follows from xacro's code; Robot Studio counts
the same way with a limit of 1,000 levels, so the two stop close to one
another (Python 3.11 stops one level earlier than 3.12 in some rows).
Five limits are lower here than there: a chain of files that each include
the next (331 against 491), a lambda that calls itself (198 against 986),
a row of operators that each take one value (399 against about 3,000),
values inside one another (199 against 1,500 and more) and the nesting of
a YAML file (199 against 480). A model that needs more is
refused here although xacro expands it. One is higher: a long row of
additions or of method calls is read here, where Python's compiler gives
up near 3,000.

**What a step is.** An operation is a step, and so is an item of a list
that is built, four characters of text that are read or made and 64 bits
of a big int; an element and an attribute are a few steps each. What is
wide is counted by its width: a
constant is a quarter of a step, so that a list of 100,000 of them is not
free to build again and again; a call of a lambda costs half a step for
each of its parameters, unpacking half a step for each name, and a name of
thousands of characters a step for every 2,048 of them each time it is
used. Reading an expression costs two steps for each of its characters,
and its parameters and arguments by name are checked in one pass.

The steps are counted, not timed, so the same document takes the same
number on every machine. The count was set by measuring: the slowest
construct found takes about 0.3 microseconds for each step it is charged,
so that one expression is stopped after about three seconds on a laptop,
and a document built to spend all of its steps after about ten.

Before 1.5.0 most of these limits did not exist. Measured with 1.4.0 on
the same laptop: `[0] * 10**8` took 21 seconds and put 300 MB into an
attribute, `math.factorial(10**7)` and a lambda with 100,000 parameters
did not come back within 25 seconds, and deep nesting (5,000 brackets,
20,000 elements inside one another, a macro that calls itself without
end) ended in the engine's own "Maximum call stack size exceeded".

## File resolution

- `$(find pkg)` and `package://pkg/...` map to the folder that holds the
  `package.xml` whose `<name>` is `pkg`. In the browser, that is a folder
  you dropped or a folder inside the zip; with no `package.xml`, a
  top-level folder named `pkg` is used. The CLI finds packages next to the
  input file's package (the usual `src/<pkg>` workspace layout) or from
  `--package name=dir`.
- ament_cmake packages often install a source folder into their share
  directory (`install(DIRECTORY description/ ...)`), so `$(find pkg)/urdf/x`
  refers to `<pkg>/description/urdf/x` in the source tree. When a file is
  missing inside a package and exactly one file exists at the same path one
  folder deeper, Robot Studio uses it and reports a `file-fallback` note.
- In the official xacro, `$(find)` goes through `ament_index_python`. The
  golden generator replaces only that lookup (see
  [`tests/corpus/SOURCES.md`](../tests/corpus/SOURCES.md)).
