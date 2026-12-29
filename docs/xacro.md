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

## How it is verified

`tests/corpus/cases.json` lists the inputs (58 at v1.4.0). For each, the official `xacro`
2.1.1 output (or error) is stored in `tests/corpus/golden/`. CI installs
xacro from PyPI, regenerates every golden and fails if one changes
(`python scripts/xacro_golden.py --check`), then compares Robot Studio's
output with the goldens (`tests/xacro-golden.test.js`).

Result at v1.4.0 (`node scripts/golden-report.js`), 58 inputs:

| Inputs                                                                                                                                                                                                                                                                                                                                                                                                               | Outcome                                                                                                                                                                                                                                         |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 28 that the official xacro expands: 13 feature fixtures (expressions, scopes, macros, conditionals, includes, arguments, `load_yaml`, comprehensions, lambda, `%` formatting, string methods), TurtleBot3 Burger / Waffle / Waffle Pi, the ROS URDF tutorial's `08-macroed.urdf.xacro`, ros2_control_demos RRBot (two argument sets), the bundled studio_mecanum model (two argument sets) and the builder's exports | 26 identical to the official output **byte for byte** (comments and layout included); 2 (studio_mecanum, two argument sets) identical except that 4 numbers each may differ by 1 ulp in the last digit, depending on the platform's `sin`/`cos` |
| 30 that the official xacro rejects (undefined names, bad conditions, missing or unused blocks, circular properties, syntax errors, a missing or malformed YAML file, a comprehension that cannot unpack, a lambda called with too few arguments, a `%` format with too few or the wrong arguments, ...)                                                                                                              | Robot Studio rejects all 30                                                                                                                                                                                                                     |

Since 1.2.0 there is no input in the corpus that the official xacro accepts
and Robot Studio rejects.

The comparison is also canonical (`src/core/canonical.js`: element order,
names, attributes and text must match; comments and attribute order may
differ). Numbers may differ by up to 4 units in the last place, and the
report says when they do: the roller positions of studio_mecanum use
`sin`/`cos`, and Python on Linux (glibc) rounds `sin(4.18879...)` one bit
differently from the JavaScript engine (V8 uses fdlibm), e.g.
`-0.027712812921102028` vs `-0.02771281292110203`. Every other successful
case is byte-identical, which the test also asserts.

The goldens are generated on Linux, as in CI. Regenerating them on Windows
gives the Windows C library's rounding for those 4 numbers, so
`--check` reports the two studio_mecanum goldens as changed there.

`%` formatting has its own check, because one fixture cannot cover it:
`scripts/percent_golden.py` makes 2,000 random formats and arguments from a
fixed seed (flags, widths, precisions, `*`, keys, every conversion, wrong
and missing arguments) and records what Python returns or raises for each;
`tests/percent-format.test.js` requires the same text, or an exception of
the same type, and CI regenerates the file with Python and fails if it
changes. Before 1.3.0 was released, 120,000 further cases from other seeds
were compared with Python 3.11 in the same way: 88,410 identical values,
31,590 exceptions of the same type, no difference.

The methods of `str` and `tuple` are checked the same way:
`scripts/str_golden.py` calls each method on 35 strings (plain names, padded
and multi-line text, accented, Chinese and Arabic-digit text, an emoji)
with typical and wrong arguments, 3,375 calls in all, and records what
Python returns or raises. `tests/str-methods.test.js` requires the same for
3,277 of them; the other 98 are the documented refusals for text that is
not ASCII (see below), and the test pins that number.

This is a corpus of 58 inputs, not a proof. Robot descriptions in the wild
may use something the corpus does not cover; please open an issue with the
input and the official output if you find a difference.

## Supported

| Feature                                        | Notes                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| ---------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `xacro:property` with `value`                  | Lazy evaluation by default (evaluated at first use, in its own scope), literal typing as xacro does (`"0.1"` is a float, `"3"` an int, `"true"` a bool, `'quoted'` a string, `"1_0"` stays text)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| Property blocks                                | `<xacro:property name="b">...</xacro:property>` inserted with `xacro:insert_block`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| Property attributes                            | `default`, `remove`, `scope="parent"` / `"global"`, `lazy_eval="false"`, computed names (`name="${prefix}_r"`)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `xacro:arg`, `$(arg x)`                        | Defaults, overrides from the CLI (`--arg x=1` or `x:=1`) or the app's argument form; args are global and set in document order, as in xacro                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `xacro:macro`                                  | Parameters with `:=` or `=` defaults (evaluated at call time), `^` and `^                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | default`inheritance from the calling scope,`*block`and`**block` parameters, nested and local macros, recursion, redefinition, typed parameters |
| `xacro:insert_block`                           | For block parameters and block properties                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `xacro:if`, `xacro:unless`                     | xacro's rules: `true`/`True`/`false`/`False`, integer strings, or any `${}` value by Python truthiness; anything else is an error, as in xacro (including `"1.0"`)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `xacro:include`                                | Relative to the including file, `$(find pkg)`, `ns="name"` namespaces (`${name.prop}`, `<xacro:name.macro/>`), glob patterns (`*`, `?`, `[...]`), `optional="true"`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `xacro:element`, `xacro:attribute`             | Dynamic element and attribute names                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `xacro:call`                                   | `<xacro:call macro="${name}" .../>`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `xacro:targetNamespace`, `xacro:eval-comments` | As in xacro                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `${...}` expressions                           | A Python expression subset evaluated by our own parser and evaluator (no `eval`, no `Function`): list and dict comprehensions and generator expressions (`[f(x) for x in xs if c]`, nested `for`s, unpacking `for a, (b, c) in`), `lambda` with defaults, `sorted(key=, reverse=)` and `min`/`max(key=)`; numbers with Python's int/float semantics (`6/3` is `2.0`, `7//2` is `3`, `-7%3` is `2`, ints are arbitrary precision), floats printed like Python (`1e-05`, `2.0`), strings, `%` formatting as Python does it (`'%s_link_%02d' % (prefix, i)`, `'%.4f' % x`: flags, width, precision, `*`, `%(key)s`, every conversion), `str.format` and the methods of `str` (`zfill`, `rjust`, `rsplit`, `partition`, `capitalize`, `title`, `isdigit`, `removeprefix`, `startswith` with a tuple, ...), lists, tuples, `dict(...)`, indexing and slicing, comparisons (chained), `and`/`or`/`not`, `a if c else b`, `in`, `is` |
| Names in expressions                           | `True False None`, `list dict map len str float int bool min max round`, `sorted` and `range` (with xacro's deprecation warning), `python.*` (`abs all any sum tuple zip enumerate reversed ord repr divmod sorted range` and the above), every common `math` function and constant both bare and as `math.*` (`pi e tau inf nan sin cos tan asin acos atan atan2 sinh cosh tanh asinh acosh atanh sqrt cbrt exp expm1 log log10 log2 log1p pow fabs floor ceil trunc fmod copysign hypot degrees radians isclose isnan isinf isfinite factorial gcd`), `xacro.load_yaml` ([Reading YAML](#reading-yaml)), `xacro.arg xacro.tokenize xacro.message xacro.warning xacro.error xacro.fatal xacro.print_location xacro.abs_filename xacro.dotify`                                                                                                                                                                                |
| `$(...)` substitutions                         | `$(arg)`, `$(find)`, `$(env)` and `$(optenv)` (the CLI reads the shell environment like xacro; the web app has none, so there `$(env X)` fails and `$(optenv X d)` gives `d`), `$(eval ...)`, `$(cwd)`, `$(dirname)`; `$$` escapes                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| Errors                                         | file:line of the element being processed, plus "when instantiating macro" and "included from" lines, like xacro's own trace                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| Warnings                                       | Unknown attributes on directives, redefined globals, deprecated direct calls, ignored include children, unmatched globs                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |

## Reading YAML

`xacro.load_yaml('file.yaml')` reads joint limits, calibration, kinematics
and similar parameters, as descriptions such as Universal Robots'
`ur_description` do. The path is relative to the file that calls it, or
absolute (`$(find pkg)/config/x.yaml`). The file is listed with the model's
other files, and the deprecated bare `load_yaml()` works with xacro's warning.

The official xacro reads YAML with PyYAML, so Robot Studio's reader
(`src/core/yaml.js`, no dependency) follows PyYAML's rules, including the
ones that surprise:

| In the file                                             | Value in `${}`                                                       |
| ------------------------------------------------------- | -------------------------------------------------------------------- |
| `yes` `no` `on` `off` `true` `false`                    | `True` / `False` (YAML 1.1)                                          |
| `1e-3`, `1.5e3`                                         | text: a float needs a dot and a signed exponent (`1.0e-3`, `1.5e+3`) |
| `017`, `0x1F`, `0b101`, `1_000`, `1:30`                 | `15`, `31`, `5`, `1000`, `90`                                        |
| `~`, `null`, nothing                                    | `None`                                                               |
| a mapping                                               | a dict whose keys are also attributes: `cfg.limits.upper`            |
| `<<: *defaults`                                         | the merged mapping; the entry's own keys win                         |
| `!degrees 90`, `!radians pi/2`                          | radians; the text is an expression                                   |
| `!millimeters 850`, `!inches 2`, `!foot 1`, `!meters 1` | metres                                                               |

How this is checked:

- `tests/fixtures/yaml/cases.txt` holds 44 documents (30 accepted, 14
  rejected). `scripts/yaml_golden.py` writes what PyYAML returns for each,
  with the type of every value, and `tests/yaml.test.js` requires the same
  values and the same rejections. CI regenerates the file with the pinned
  PyYAML and fails if it differs.
- `tests/corpus/features/load_yaml.xacro` goes through the official xacro
  like every other corpus case; Robot Studio's output is identical byte for
  byte.
- Outside the repository's tests, once, on 2026-12-29: 3,000 randomly
  generated documents written by PyYAML in block, flow and quoted styles
  gave 2,575 identical values and 425 documented refusals (multi-line quoted
  scalars, explicit keys, tags on keys), with no different value; and all 17
  robot types of `Universal_Robots_ROS2_Description` (branch `humble`,
  commit `b8de82c`) expanded to the same bytes as the official xacro 2.1.1
  (490 elements for the UR5e, five YAML files each).

## Not supported (honest list)

- **Some YAML features in files read by `xacro.load_yaml()`**: several
  documents in one file, explicit keys (`? key`), quoted scalars that span
  lines, `key: value` pairs written directly inside `[ ]`, anchors or tags
  on a block mapping's keys, and the `!!binary`, `!!timestamp`, `!!set` and
  `!!omap` tags. These stop with the file and line; nothing is guessed. A
  date such as `2024-05-01` is left as text (PyYAML makes it a date object).
  See [Reading YAML](#reading-yaml).
- **Python constructs outside the subset**: f-strings (which a xacro file
  cannot use anyway: the official xacro ends an expression at the first
  `}`, so a replacement field cannot be written), `*args` / `**kwargs`
  in calls and in lambda parameters, set literals and set comprehensions,
  the walrus operator, bytes and complex numbers. The official xacro
  evaluates these with Python's `eval`; Robot Studio rejects them with a
  message naming the construct.
- **Case rules and character classes of text that is not ASCII**:
  `capitalize`, `title`, `swapcase`, `casefold` and the `is...` tests
  (`isdigit`, `isalpha`, `isspace`, ...) need Unicode tables this evaluator
  does not carry, so on text with a character outside ASCII they stop with
  a message instead of guessing (`'é'.capitalize()`). `upper`, `lower`,
  `isascii` and every method that does not depend on a character's class
  (`zfill`, `split`, `replace`, `partition`, ...) work on any text.
  `str.encode`, and the `start` / `end` arguments of `find`, `count`,
  `startswith` and their relatives, are not supported.
- **A generator expression is evaluated at once** and is a list, so
  `str((x for x in y))` differs from xacro's `<generator object ...>`; as
  the argument of `sum`, `max`, `list`, `' '.join` and so on, the usual
  form, the result is identical.
- **Work limits**: an expression may run 2,000,000 comprehension steps and
  lambda calls, and lambdas may nest 200 calls deep; beyond that it stops
  with `MemoryError` or `RecursionError`. Python has no step limit (and a
  recursion limit of about 1,000), so a model that needs more is refused
  here although xacro would expand it, slowly.
- **Uncommon builtins**: `python.isinstance`, `type`, `vars`, `hash`,
  `filter`, `slice`, `set`, `frozenset`, `complex`; `math` functions not
  listed above (e.g. `math.prod`, `math.dist`, `math.comb`).
- **`map()` returns a list**, not an iterator; `str(map(...))` therefore
  differs from xacro (`list(map(...))`, the usual form, is identical).
- **Large integers beyond 2^53** in float contexts and **last-ulp
  differences in `sin`/`cos`/`exp`**: ints are exact (BigInt), but float
  math uses the JavaScript engine's functions, which may differ from the C
  library in the last bit for some inputs. None of the corpus inputs shows
  a difference.
- **`$(dirname)`**: the PyPI xacro 2.1.1 fails on it ("Cannot substitute
  $(dirname), no file/directory information available"); Robot Studio
  returns the folder of the current file, as the wiki documents.
- **`xacro:attribute` with a non-text value**: the official xacro crashes
  when writing such a document (`argument of type 'float' is not a
container`); Robot Studio converts the value to text.
- **Comment removal before directives** follows xacro's rule for the
  common cases (comments directly above a property, macro, include, arg,
  `if`/`unless` or macro call are dropped) but not its exact handling of
  blank-line markers; comments never affect the robot model.
- **`--deps`, `--root-dir`, `-q/-v`** and other options of the xacro
  command are not offered by `robot-studio xacro`.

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
