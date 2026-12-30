# Changelog

All notable changes to this project are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project uses
[Semantic Versioning](https://semver.org/).

## [1.9.0] - 2026-12-30

Validation: software tests only; nothing here touches a robot.

1.8.0 drew each link's inertia as a box and left it to the eye to say which
boxes are wrong. The page now says so itself, where it can prove it.

### Added

- **Red boxes** ([model.md](docs/model.md#red-boxes)). A box that no body
  inside its link's visual and collision shapes can have is drawn in red,
  and one of two new findings, both warnings, says why, with the direction
  and the lengths that show it:
  - `com-outside-shapes`: the centre of mass is outside the shapes;
  - `inertia-exceeds-shapes`: the mass would have to lie further out than
    the shapes reach. Along a direction where the shapes reach from lo to
    hi and the centre of mass is at c, a body's inertia box is at most
    sqrt(12 (hi - c)(c - lo)) long (the inequality of Bhatia and Davis):
    1.73 times the shapes with the centre of mass in the middle, nothing
    with it at the end.

  A report is a proof, on the assumption that the link's mass lies inside
  its shapes. A box that is not red has passed the directions that were
  tried, and no more is said of it. Room is left for rounded numbers: a
  hundredth of the link's size at each end, a twentieth of the moments.

- **Meshes are measured for it.** The 3D view takes the bounding box of
  every mesh that it has drawn, and a link that has a mesh gets its
  findings when the meshes have loaded.
- On the bundled examples, whose files are unmodified:
  - studio_mecanum, RRBot and every builder template: nothing;
  - TurtleBot3 Burger: the caster (a cube of 1.1 m on a part of 3 cm), the
    LiDAR, and the chassis, whose box has the right size and the wrong
    place: its centre is at the chassis's underside;
  - the URDF tutorial robot: the five parts of the gripper, three for a
    cube of 35 cm and two for a centre of mass 6.6 cm outside the mesh.
- The sentence under the view counts the red boxes, and **Inertia as a
  box** in a link's details says when the box is one. The selected link's
  box stays in the colour of the selection and keeps red edges. Colour is
  not the only sign: the sentence, the findings and the details say it.
- `robot-studio check` reports the two findings for links whose shapes are
  boxes, spheres and cylinders. It does not measure meshes, and a new line
  of its summary says how many links that leaves unchecked (the names are
  in `inertiaAgainstShapes` with `--json`).
- `scripts/browser-smoke.mjs --expect-unfit LIST`, and a fifth step of
  `--inertia` (both under Verification).

### Changed

- **`check --strict` fails on the two new warnings.** A description that
  passed with 1.8.0 can fail now: TurtleBot3's file goes from two warnings
  to three. There is no switch to leave a check out; a link whose shapes
  are meant to be smaller than the part is the case that needs one.
- The page's findings are sorted worst first across what the model and the
  view found (the view's findings on meshes used to come last).

### Fixed

- `docs/model.md` said of TurtleBot3 that "chassis and wheels fit". The
  wheels do. The chassis's box has the size of the chassis and is centred
  on the link's origin, at its underside: read off the picture wrongly in
  1.8.0, and found by the new check.
- The README's validation table gave the number of tests of 1.6.0.

### Verification

- 484 Node tests (472 in 1.8.0); coverage of `src/core` 99.7 % lines,
  97.2 % branches, 98.6 % functions, with thresholds enforced.
  `src/core/inertiafit.js` is covered in full:
  - how far each shape reaches, against points of 300 random shapes;
  - 500 bodies of random point masses inside random shapes, the inertial
    in a random frame: none is reported;
  - 2,000 such links with every number written with three significant
    digits: none is reported;
  - the most that a body can have, all of the mass at the two ends of a
    box: reported just past the margins and not before. A solid box is
    reported from about 3.3 times its inertia, a disc from 4.5 times, a
    ball from 5.6 times;
  - 600 inertials made larger or smaller and moved at random, two thirds
    of them reported: for each report the reach of the shapes is found
    again from points of the shapes, and the variance from the tensor;
  - what is passed over, the texts of the findings, and the findings of
    every bundled example and builder template.
- **The first rule reported rounding, and was changed before release.** It
  allowed nothing at the end of the shapes: with the centre of mass on the
  surface, any box at all was too long. Bodies inside their shapes were
  never reported, but of 100,000 of them with the inertial written with
  six significant digits 411 were, and with three digits 3,527. The shapes
  now count as longer at each end by a hundredth of the link's size, and
  that size includes the link's origin: a small part far from its origin
  is placed no better than to a part of that distance. The same run now:
  no report with six, four and three digits, 4,797 with two. With every
  number of the link rounded (100,000 links of less extreme proportions):
  none with three digits or more, 417 with two. A file that coarse can
  still be reported for its rounding, and the documentation says so.
  (One-off runs, not part of the suite; 300,000 exact bodies gave no
  report under any rule that was tried.)
- The price of that room, on the examples: the legs of the tutorial robot
  (10 kg with the inertia of a cube of 2.4 cm, at the hip) were reported
  by the first rule and are not now. Such a body is possible.
- In CI and after every deploy against the live site (headless Chrome):
  - `--inertia`, in both themes, has a fifth step with real typing: every
    moment of the builder's chassis four times as large is a box twice as
    long, 0.6 m on a chassis of 0.3 m. It is painted red (236,057 reddish
    pixels where there were 5,832 on the development machine), the
    sentence counts it, and the finding has its lengths to the digit;
    computed from the geometry again, nothing is red and the picture is
    what it was, pixel for pixel;
  - `--expect-unfit` opens the examples with the switch on: five red
    boxes on the tutorial robot and three on TurtleBot3, with their meshes
    measured, none on studio_mecanum and RRBot; the findings, the sentence
    and the selected link's details have to agree.
- axe-core: no violations with red boxes shown, in both themes in CI, and
  at phone width on the development machine.

## [1.8.0] - 2026-12-30

Validation: software tests only; nothing here touches a robot.

A robot description carries six numbers of inertia for every link, and the
3D view showed none of them. They are now drawn as boxes that can be held
against the links.

### Added

- **Inertia as boxes** ([model.md](docs/model.md#inertia-as-boxes)). The
  view's new **Inertia** switch draws, for every link that has an inertial,
  the solid box of uniform density with the link's mass and moments, at its
  centre of mass and on its principal axes, as Gazebo's inertia view does.
  A box the size of its link is an inertia that fits; a box far larger or
  smaller is one to look at again. On the bundled examples, whose files
  are unmodified:
  - every box of studio_mecanum and of RRBot is its link;
  - TurtleBot3's caster of 5 g has the inertia of a cube of 1.1 m;
  - the URDF tutorial robot has cubes of 35 cm for the 50 g parts of its
    gripper, and cubes of 2.4 cm on its body of 10 kg.
- **A sentence under the view** says how many links have a box and whose
  box is the longest: a box of a metre on a small robot fills the view, and
  the sentence says whose it is.
- **Inertia as a box** in the details of a link and **As a box** in the
  builder's properties: the sides in metres, or why there is no box (no
  mass, no inertia, an inertia that no body has).
- The boxes go with their links: with the joint sliders, in a simulation,
  and under the builder's handles while a joint is dragged. The selected
  link's box is in the colour of the selection. The switch is kept in a
  copied link.
- `scripts/browser-smoke.mjs --inertia` (the scenario under Verification).

### Changed

- At phone width the line under the 3D view is no longer hidden as a
  whole: the words on the mouse still are, the sentence on the inertia
  boxes is shown (not while a simulation runs: its readout and the sticks
  need the room).

### Verification

- 472 Node tests (465 in 1.7.0); coverage of `src/core` 99.7 % lines,
  97.1 % branches, 98.6 % functions, with thresholds enforced.
  `src/core/inertiabox.js` is covered in full:
  - the boxes of the solids whose inertia is known: a box is its own box, a
    cylinder of radius r is a square of side 1.73 r, a sphere is a cube of
    side 1.55 r;
  - 400 random boxes turned at random: the box comes back on its axes, and
    the inertia of the box that is drawn is the tensor;
  - 300 bodies of random point masses: each side squared is twelve times
    the variance of the mass along it, and no side is more than 1.73 times
    the body's extent. So a box more than 1.73 times as long as its link is
    the inertia of no body of the link's size;
  - the tensors that give no box, and the boxes of the four bundled
    examples.
- A new browser scenario in CI (`--inertia`, headless Chrome, both themes,
  once from a link that has the switch on) and after every deploy against
  the live site, with real clicks and typing:
  - on studio_mecanum, eight boxes and the sentence; switched off and on
    again, the view is the same pixel for pixel;
  - a wheel turned by an eighth of a turn takes its box with it: the
    pixels that the boxes cover change, and none change when nothing is
    turned;
  - the selected link's box is the one in the colour of the selection, and
    the details give its size;
  - in the builder, the chassis's box is the chassis; twice the mass leaves
    the box and the picture as they were; a moment larger by 4 % gives a
    flatter box; a moment a hundred times larger gives none, and the
    sentence says so; computed from the geometry again, the picture is
    what it was.
- **An absurd inertia is drawn and logs nothing.** Moments of 1e200 kg m²
  are a cube of 1e100 m. Before this was handled, a file with such a link
  made the 3D library log errors, and a box of a kilometre was not drawn
  at all: found by opening such a file while this was written, not
  reported by anyone. A box is now drawn as far as the view reaches, the
  sentence says how many are, and the numbers stay what they are. The
  scenario types such moments and checks that the whole view is tinted and
  that the page logs no error.
- The handles scenario runs once more in CI with the boxes drawn: what a
  drag showed is the edited robot, pixel for pixel. Tried once with the
  boxes left out of the drag: 11,655 of 534,352 pixels differ, and the
  scenario fails.
- axe-core: no violations with the boxes shown, in both themes in CI, and
  at phone width on the development machine.

## [1.7.0] - 2026-12-30

Validation: software tests only; nothing here touches a robot.

The builder gets handles in the 3D view: the "transform gizmo" that the
roadmap has listed as not done since 0.2. Until now a joint was placed by
typing six numbers.

### Added

- **Handles on the selected link** while a robot is edited
  ([builder.md](docs/builder.md#handles-in-the-3d-view)). The edit bar
  chooses between them:
  - **Move**: three arrows along the axes of the parent link. Dragging one
    changes one number of the joint's `xyz`, in steps of 1 mm (1 cm with
    Shift).
  - **Rotate**: three rings about the joint frame's own axes. Dragging one
    turns the joint in steps of 1° (15° with Shift); of roll, pitch and
    yaw, what the turn leaves as it was stays the number that it was.
  - **No handles**.
- **One drag is one edit.** The links below the joint follow the pointer,
  and the edit bar and the Origin fields show the numbers as they change.
  The robot changes when the pointer is let go, as one step for Ctrl+Z.
  Escape drops a drag, and a press that is let go where it was changes
  nothing. What a drag writes is on a step: a number someone would have
  typed.
- The handles keep their size on the screen and take a press before the
  camera does; everywhere else the view orbits, pans, zooms and selects as
  before. A finger takes a handle from further away than a mouse. There
  are none on the root link, and none while the view shows a simulation, a
  live robot or a replay. An arrow that points at the camera and a ring
  seen from its edge are not dragged, and the page says why.
- **The undo button says "turn"** for a new origin that keeps `xyz`
  ("Undo turn lidar_joint"), from the fields as from the rings; "move" as
  before otherwise.
- `scripts/browser-smoke.mjs`: `--gizmo` (the scenario under Verification),
  `--gizmo-shots` and `--click`.
- **A test follows every relative link of the project's Markdown** (210 in
  22 pages: the README, this changelog, the documentation): each leads to
  a file of the repository, and to a heading where it names one. The
  release notes are this changelog's entry with those links made absolute.

### Fixed

- **The page's footer said "Robot Studio 1.0"** in every release from
  1.0.0 to 1.6.0: it had been written by hand. It shows the version that
  the page runs, and a test keeps that version the same in the module,
  `package.json`, the lock file and the changelog.

### Verification

- 465 Node tests (451 in 1.6.0); coverage of `src/core` 99.7 % lines,
  97.1 % branches, 98.6 % functions, with thresholds enforced. The
  geometry of a drag (`src/core/builder/gizmo.js`) is covered in full: the
  pointer's place along a line and around an axis for random lines, rays
  and axes, a turn against rotation matrices for 300 random origins, and
  what moves against forward kinematics of an edited robot.
- A new browser scenario in CI (`--gizmo`, headless Chrome, both themes)
  and after every deploy against the live site. It drags the handles with
  real mouse events and reads what happened from the URDF that the page
  shows:
  - an arrow dragged 60 pixels moves one number of `xyz`, onto its step,
    as one edit, and ends under the pointer;
  - **what the view showed while the arrow was held is, pixel for pixel,
    the view of the edited robot**, and after undo the view is, pixel for
    pixel, what it was;
  - Shift, Escape, a click, a finger 14 pixels beside an arrow (where the
    mouse misses it), a number typed into a field and not yet entered, and
    an edit that arrives while an arrow is held;
  - a quarter turn of each ring is a quarter turn about that axis, by
    rotation matrices, on a frame that is turned already; an arrow under a
    turned parent follows the parent's axis;
  - beside the handles the camera turns and nothing is edited; no handles
    when switched off, on the root link, and during a simulation; an arrow
    that is held when a simulation begins is let go of, and nothing is
    edited.
- The other browser scenarios of CI on the local server, in headless Edge,
  with no console errors; axe-core finds nothing in the builder with the
  new buttons.
- The corpus, the lists of cases and the Universal Robots comparison of
  1.5.0 are unchanged and pass.

## [1.6.0] - 2026-12-30

Validation: software tests only; nothing here touches a robot.

Robot Studio opens files that come from other people: a robot description,
a recording, a zip, a link. This release is the result of reading its own
code with such a file in mind, and of giving it 559 damaged recordings.
Everything below was found that way; nothing was reported from outside,
and none of it is known to have been used. Update if you open models or
recordings that are not your own, and before you export a ROS 2 package
from one.

### Security

- **An exported package ran code from the robot's name.** The launch file
  of a ROS 2 package export had the robot's name in it as Python source: a
  robot named `r"+str(print("x"))[:0]+"` ran that expression on
  `ros2 launch`. The name was also part of the paths in the zip: a robot
  named `../../../../tmp/x` gave a file the path
  `tmp_x_description/urdf/../../../../tmp/x.urdf`, which an unpacker that
  follows `..` writes outside the folder. Names are now data in every file of a
  package: string literals in the launch file, YAML strings in the RViz
  configuration, text in `package.xml` and the README, and file names that
  cannot leave the folder. CI exports a model written to do all of this,
  builds it with colcon, loads its launch file with the real `ros2 launch`
  and reads the RViz file with a YAML parser
  ([builder.md](docs/builder.md#names-in-exported-files)).
- **`export -f package` copied any file a model named as its mesh** into
  the package: `<mesh filename="/home/you/.ssh/id_rsa"/>` in a URDF from
  someone else put that file into a zip that may be shared. Only files
  with a mesh extension are copied now, and a note lists every mesh taken
  from outside the robot's folder.
- **Simulation settings in a link could change `Object.prototype`.** The
  `ss` parameter of a link, and `--set` on the command line, followed keys
  such as `__proto__` and `constructor.prototype`: a link could break the
  page it opened, or change how it behaved until it was reloaded. A
  setting is now a field of the fixed list, and any other key is refused.
- **What is sent to a robot is bounded by the page, not by the model.**
  Driving scales commands to a fraction of the model's wheel limit, and a
  model is a file: wheels of 10 m radius or a velocity limit of 10⁹ rad/s
  made any fraction fast. No command leaves the page above 2 m/s or
  2π rad/s now, whatever the model says; a command that is not a number is
  sent as zero, and a model whose wheels have no usable size cannot be
  driven. This is a bound on what a file can do, not a safe speed
  ([ros2.md](docs/ros2.md#driving-cmd_vel-and-the-dead-man-switch)).
- **`robot-studio studio` and `scripts/serve.js` served the whole folder
  they ran from**, `.git` and `node_modules` included, and to any `Host`:
  a web page elsewhere could read those files through a name that points
  to 127.0.0.1 (DNS rebinding). They now serve the files the page consists
  of, the list the GitHub Pages deploy publishes, and answer only to
  `127.0.0.1`, `localhost` and `[::1]`.
- **One message or one file could keep Robot Studio busy for minutes, or
  for ever.** Each of these is bounded now, and refused with a message
  where that is the right answer:
  - a LiDAR scan with a huge range (180 rays of 1,000 km: 24 s for one
    scan), from a robot or a recording. A `range_max` above 1,000 m is
    read as 1,000 m, and a ray is followed to the edge of the map and no
    further, which changes no cell of the map;
  - a scan whose `angle_increment` is so large that the angle of a beam
    is no number any more: the map update did not end. Such angles are
    refused, and a ray without an end is no return;
  - a zip entry that unpacks to more than the archive says (64 MB behind
    a stated 10 bytes), and an archive of more text than is ever read:
    unpacking stops at the stated size, and at 256 MiB of text;
  - text made for it in a `package.xml` or among the files of a folder
    (160,000 characters of `<!--`: 8 s to find the package's name; a
    `.urdf` file of 160,000 characters of `<robot `: 3.3 s to choose which
    file to open): both are one pass now, and give the same answer as
    before on 800,000 generated texts;
  - a recording whose table has far more column names than its lines have
    values (10,000 names over 10,000 short lines, 0.1 MB of text: 770 MB
    set aside before the first line was refused, and a hundred times that
    for ten times each), whose summary names any number of MCL particles
    (20 million: 600 MB before the first scan, and a replay of 2 s that
    had not finished after five minutes), or whose commands run for a year
    of simulated time (`compare` simulates at most 3,600 s);
  - a Gazebo tag in a model that asks for any number of LiDAR beams (20
    million: 2 s of simulation had not finished after two minutes): what
    a model asks for is taken within what the settings allow;
  - a robot that sends frame after frame on `/tf`: 4,096 are kept.
- **Names are no longer keys of ordinary objects.** A joint, a frame, a
  column or a xacro argument called `constructor`, `toString` or
  `__proto__` was read as what every JavaScript object has under that
  name: a joint named `constructor` had a function for an angle, and
  `__proto__` was dropped. They are names like any other now, in the page,
  the live view, replays and links.
- **Control characters are not sent to the terminal.** The command line
  prints names from models, recordings and folders, and an escape sequence
  in one could clear the screen, change the window's title or make one
  file name read as another. Written to a terminal, such characters are
  shown as `\x1b`; output to a file or a pipe is unchanged.

### Added

- **The live view keeps up with the robot.** Scan matching takes about
  40 ms a scan on the development machine and much longer on a slow one, and a
  LiDAR does not wait: the page fell behind by as much as it was slow.
  After a scan that took _c_ ms, the scans of the next _c_ / 2 ms are now
  counted and left out, and the HUD says how many
  ([ros2.md](docs/ros2.md#live-robot-over-rosbridge)). With 300 ms added
  to every scan, the client was at rest 21 to 34 ms after the replay
  stopped; before, 2.4 s.
- **Speeds in the units of the robot.** The driving banner and the line
  under the button say what the chosen fraction means in m/s and rad/s,
  before arming and while armed, and say so when it is Robot Studio's
  ceiling that limits the speed.
- **`tests/hostile-input.test.js`**: what a file from someone else must
  not be able to do, one test for each entry above, and
  `tests/fixtures/hostile_names.urdf` for the CI job that builds exported
  packages.

### Changed

- **A package's name follows REP 144**: single `_` between letters and
  digits, none at the end, at most 80 characters of the robot's name. A
  robot named `my--robot` gives `my_robot_description` (1.5.0:
  `my__robot_description`); names without doubled or trailing separators
  give the name they gave before.
- **Recordings are read with limits** on times (0 to 10¹⁰ s), names (256
  characters), tables, scans and the summary's lists; a recording that
  breaks one is refused with a message that names it, where 1.5.0 read it,
  crashed or took very long
  ([ros2.md](docs/ros2.md#a-recording-from-someone-else)). A LaserScan
  from a robot with `angle_min` or `angle_increment` beyond ±1,000 rad is
  dropped and counted like any other message that fails its checks.
- **A file that cannot be written** is a file error: one line and exit
  code 3, where there was a stack trace and exit code 1.
- **Downloads from the page** are named like the files of a package:
  characters that are not letters, digits, `_`, `-` or `.` become `_`.

### Fixed

- **The xacro export of a template robot whose name contains `--`** was
  not well-formed XML (the name stood inside a comment), and neither the
  official xacro nor Robot Studio could read it. The header of such an
  export names `this_file.urdf.xacro`, and a comment written by any
  exporter is kept well-formed whatever text goes into it.
- **`compare` on a recording that lacks one of its command columns or one
  of its eight wheel columns** stopped with a `TypeError` and a stack
  trace. Without all three command columns it now says that the recording
  has no commanded twist; without all the wheel columns it compares the
  joint velocities in their place, says so in a note, and the report says
  "JointState samples" where it counted them as WHEEL_STATE.
- **A test of the live view failed on a slow CI runner** after the 1.5.0
  merge (timed out waiting for the replay to drain; it passed when run
  again). The cause was the backlog described under Added, not the test:
  it took 15 s on Linux even when it passed.

### Verification

- 451 Node tests (428 in 1.5.0); coverage of `src/core` 99.7 % lines,
  97.1 % branches, 98.6 % functions, with thresholds enforced.
- The map update with any range, angle and pose gives the same cells as
  lidar-slam-lab's own `integrateScan` on 400 generated scans in the test
  suite (4,000 outside it), where that one finishes.
- 559 damaged copies of a simulated recording, each through `replay`,
  `bag` and `compare` (1,677 runs, by hand, not a CI job): none crashed,
  308 runs were refused with a message and 1,367 ran. The slowest was
  `compare` on a recording of 1,000 s, which simulates them and takes
  135 s.
- Every "before" above was measured again on the released 1.5.0, next to
  the same file on this release.
- The fixed frame of an exported RViz configuration read by PyYAML 6.0.4
  is the link's name for 40,378 generated names, the words YAML has other
  meanings for among them (by hand; 2,000 of them in the test suite,
  through Robot Studio's own YAML reader).
- The corpus, the lists of cases and the Universal Robots comparison of
  1.5.0 are unchanged and pass.
- The browser scenarios of CI (every example, builder, simulation, live
  view, replay, keyboard, guided example) on the local server as it is
  now, in headless Edge, with no console errors.

## [1.5.0] - 2026-12-30

Validation: software tests only; nothing here touches a robot.

Until now Robot Studio's xacro was compared with the official one on whole
robot descriptions. This release compares it at the edges too: every
section of the xacro documentation, 2,478 expressions, 1,936 small
documents and 2,572 YAML documents, each with the answer of the
official xacro, Python or PyYAML stored next to it. Where the two differed,
Robot Studio changed. What it still does not do is listed in
[docs/xacro.md](docs/xacro.md#not-supported-honest-list) and refused with
a message.

**A file that the official xacro refuses is now refused here too.** That
can make a xacro file fail that 1.4.0 expanded: see Changed.

### Added

- **`str.format` and `str.format_map` as Python does them**: numbered,
  named and automatic fields, `{0[key]}` and `{0.attr}`, `!r` `!s` `!a`,
  and the whole format specification (fill and alignment, sign, `z`, `#`,
  `0`, width, `,` and `_` grouping, precision, every type), with a field
  inside a specification (`{:{width}.{precision}f}`). Before, a field
  could name its value and nothing else. xacro ends `${...}` at the first
  `}`, so the template comes from a property or a YAML file.
- **Sets**: `python.set` and `python.frozenset` with every method and
  operator, to count what is distinct or to test membership. What would
  show the order of a set's items is refused with a message that says to
  sort first, because that order differs from one run of Python to the
  next.
- **Every name of xacro's `python` namespace**: `isinstance`, `issubclass`,
  `type`, `hash`, `filter`, `slice`, `set` and `frozenset` are new
  (`complex` and `vars` are there to say why they are refused).
- **Methods and arguments that were missing**: `start` and `end` for `find`,
  `count`, `index`, `startswith` and their relatives; arguments by name
  wherever Python takes them (`split(sep=',')`, `enumerate(xs, start=1)`,
  `min(xs, default=0)`, `zip(a, b, strict=True)`, `str(object=x)`);
  `int(text, base)` for every base up to 36; `bit_length`, `is_integer`,
  `conjugate`, `real`, `imag`, `numerator`, `denominator`; `count`,
  `index`, `start`, `stop` and `step` of a range; the views of a dict as
  sets (`d.keys() & other`, comparisons, `isdisjoint`); a method taken from
  its type (`str.upper('a')`, `key=str.lower`).
- **Expressions laid out as Python reads them**: a comment (`# ...`) and a
  backslash at the end of a line, next to the line breaks inside brackets
  that worked before.
- **Names in any script**: `größe`, `длина` and `長さ` are property names
  and names in expressions, read in the NFKC form as Python reads them.
- **What stands around the robot element is kept**: processing
  instructions, the DOCTYPE and the comments after the root are written to
  the output as the official xacro writes them. Before, they were dropped.
- **A warning for a URDF that is not well-formed XML** (`xml-not-well-formed`):
  the file still opens, and the finding names the first thing a strict XML
  reader stops on, with its line.
- **The xacro documentation in the corpus**: 32 new inputs, one for each
  section of the wiki and one for each thing a section says cannot be done.

### Changed

These follow the official xacro and can make a file fail that 1.4.0
accepted. Each stops with a message that says what to change.

- **A xacro file must be well-formed XML with namespaces.** A file that
  uses `xacro:` without `xmlns:xacro="http://www.ros.org/wiki/xacro"` on
  its root, a prefix that nothing declares, `--` inside a comment, an XML
  declaration that is not at the very start or whose version is not `1.`
  and digits, `]]>` in text and a reference to a character that XML does
  not allow are errors, as they are for the official xacro (the version
  only where its Python has a recent expat: 2.8.5 and 2.9.0 check it,
  2.6.0 to 2.8.1 take any value). A plain URDF is still read leniently,
  now with the warning above.
- **`xacro:attribute` and `xacro:element` need text**: a number as the
  value or the name (`value="${1.5}"`) is an error, as the official xacro
  fails on it; 1.4.0 wrote `1.5`. Write `${str(1.5)}`. A value that is
  false to Python (`${0}`) gives an empty attribute, as in xacro.
- A macro whose `params` is white space only is an error, as in xacro.
- **Limits** (see Security): a list of more than 1,000,000 items is refused
  (1.4.0 allowed a comprehension of 2,000,000 steps), as are text of more
  than 5,000,000 characters and an int of more than 100,000 bits; `str()`
  of an int of more than 4,300 digits is a `ValueError`, as in Python.
- **Python 3.12 where the versions differ**: `python.sum([0.1] * 10)` is
  `1.0` (it was `0.9999999999999999`, the answer of Python 3.11 and
  earlier). The table is in [docs/xacro.md](docs/xacro.md#which-python).
- A namespace (`${math}`) as text is refused; 1.4.0 printed `<math>`,
  xacro prints every name it holds.
- `zip(a, b, strict=True)` raises when the lengths differ, and `sum()` of
  strings is a `TypeError`, as in Python; 1.4.0 ignored `strict` and joined
  the strings. A slice of a range is a range, the views of a dict print as
  Python prints them (`dict_items([('a', 1)])`, where 1.4.0 printed a
  list), and a lambda prints as `<function <lambda>>`.
- A line break in an expression outside brackets (written `&#10;` in an
  attribute) is a `SyntaxError`, as in Python; 1.4.0 read on.
- **YAML read as PyYAML reads it**: a tab is white space only inside a
  quoted or a block scalar and in a comment (1.4.0 took `a:<tab>1`);
  control characters are refused; a date with a time is the text Python
  prints for it (`2024-05-01 10:00:00+00:00`) and a date as a key is
  refused; a no-break space is not white space.
- An empty CDATA section leaves nothing in the output.

### Fixed

- **YAML merges**: where two merged mappings hold the same key, 1.4.0 took
  the value of the one merged last. PyYAML does not, and PyYAML 6.0.4 and
  the releases before it do not agree with one another either. Such a
  merge is now read as both read it where they give the same value, and
  refused with the key and the line where they do not. The keys of a
  merged list (`<<: [*a, *b]`) come in the order of PyYAML 6.0.4.
- YAML: a literal block at the end of a file without a line break got one
  added; of the keys `1`, `1.0` and `true`, which are one key to Python,
  the last one written was kept where Python keeps the first; a carriage
  return alone did not end a line.
- `int('z', 36)`, `int('٣')` and `float('1_0')` were errors.
- `'%s' % python.range(3)` was a `TypeError`.
- A lambda with many parameters, and a call with many arguments by name,
  were read in quadratic time: 20,000 parameters took 1.6 s and now take
  0.1 s.
- Deep nesting (5,000 brackets, 20,000 elements inside one another, a
  macro that calls itself without end) ended in the JavaScript engine's
  own "Maximum call stack size exceeded". It is now an error of the
  document that names the limit.

### Security

Robot Studio runs the xacro files it is given, in the page and in the
CLI. Two things are hardened; neither is known to have been used.

- **A file can no longer take unbounded time or memory.** Everything that
  costs either is counted, and a document that goes over a limit stops
  with an error that names it: 10,000,000 steps for one expression and
  50,000,000 for a document, and limits on the size of text, lists, ints,
  the output and every kind of nesting. One expression is stopped after
  about three seconds on a laptop at worst, a document after about ten.
  Measured with 1.4.0 on the same laptop: `[0] * 10**8` took 21 seconds
  and put 300 MB into an attribute, and `math.factorial(10**7)` did not
  come back within 25 seconds. The limits are far above what a robot
  description needs (a Universal Robots arm takes about 159,000 steps) and
  are listed, with what the official xacro does in each case, in
  [docs/xacro.md](docs/xacro.md#limits).
- **Names of JavaScript's own objects are not found any more.** In 1.4.0
  `${'x'.constructor}`, `$(arg toString)`, `$(env constructor)` and
  `xacro.arg('valueOf')` gave a JavaScript function where Python has no
  such name, printed as `<DOM Element: Object>` or
  `function toString() { [native code] }`; an argument named `toString`
  did not take its default, and an attribute named `__proto__` was dropped
  from the output. No such function could be called from an expression,
  and nothing was changed by it. All are now what Python gives: an
  `AttributeError`, an undefined argument, or the name as it stands.

### Not supported

The list in [docs/xacro.md](docs/xacro.md#not-supported-honest-list) is
now complete as far as the comparisons below reach, and each entry stops
with a message: complex numbers, the order of a set's items, `nan` as a
key or an item that is compared, `hash()` of text, a namespace used as a
dict, case rules of text that is not ASCII, 19 functions of `math`
(`comb`, `prod`, `isqrt`, ...), a few methods (`str.encode`,
`int.bit_count`, `float.hex`, ...), some YAML (explicit keys, `!!set`,
`!!binary`, `%TAG`, a merge on which PyYAML's releases differ) and a
DOCTYPE with an internal subset. `map`, `filter`, `zip`, `enumerate` and
`reversed` give lists, which shows when one is printed, indexed or walked
through twice.

### Verification

- 428 Node tests (268 in 1.4.0); coverage of `src/core` 99.7 % lines,
  96.8 % branches, 98.7 % functions, with thresholds enforced.
- **Corpus**: 91 inputs (58 in 1.4.0) against the official xacro 2.1.1.
  Of the 52 it expands, 48 are identical byte for byte, 2 differ by at
  most one unit in the last digit of a few numbers (`sin` and `cos` of the
  platform), and 2 are refused on purpose; the 39 it rejects are rejected
  here.
- **Lists of cases**, each regenerated and checked in CI with its
  reference on Python 3.12, the expressions and documents on 3.13 as well:
  - 2,478 expressions against the official xacro's own evaluation: 2,368
    identical values or exceptions of the same type, 110 documented
    refusals, each pinned by its reason;
  - 1,936 small documents against the official xacro: 606 give the same
    text byte for byte, 1,320 fail in both (1,206 of them are no XML to
    expat), 10 are documented refusals;
  - 4,000 `str.format` calls and 2,000 `%` formats against Python: all
    identical;
  - 5,265 method calls on text against Python: 5,167 identical, 98
    documented refusals, all for text that is not ASCII;
  - YAML against PyYAML 6.0.4: 129 named documents and 2,230 short ones,
    all identical; 213 merges against PyYAML 6.0.4 and 6.0.3: 171 read as
    both read them, 6 rejected by both, 36 refused because the two differ;
  - the characters of an XML name, asked of expat one by one.
- **Outside the test suite**, on the released code: about 1,016,000
  generated expressions, 24,500 generated documents and 20,500 generated
  YAML documents compared with the official xacro and PyYAML, with no
  difference left that is not listed in the documentation; all 17 robot
  types of `Universal_Robots_ROS2_Description` expand to the same bytes
  as the official xacro; the lists of expressions and documents are the
  same files when Python 3.11 or 3.14 writes them.

## [1.4.0] - 2026-12-29

Validation: software tests only; nothing here touches a robot.

### Added

- **The methods of `str` that were missing.** The official xacro runs
  Python, so every string method works there; here only a dozen did. Now
  also: `zfill`, `rjust`, `ljust`, `center`, `rsplit`, `splitlines`,
  `partition`, `rpartition`, `rfind`, `index`, `rindex`, `capitalize`,
  `title`, `swapcase`, `casefold`, `removeprefix`, `removesuffix`,
  `expandtabs`, `isdigit`, `isdecimal`, `isnumeric`, `isalpha`, `isalnum`,
  `isspace`, `isupper`, `islower`, `istitle`, `isidentifier`, `isascii`;
  `replace` with a count, and `startswith` / `endswith` with a tuple.
  So `'module_' + str(n).zfill(3)` and `joint.rsplit('_', 1)[0]` expand.
- `count` and `index` on a tuple.

### Fixed

- `split()`, `strip()` and their relatives use Python's whitespace, not
  JavaScript's (which differs for `\x1c`-`\x1f`, `\x85` and `\ufeff`), and
  `split(None, n)` keeps the rest of the text as Python does.
- `find` and `count` count characters, not UTF-16 units, and
  `'abc'.count('')` is 4.
- `repr` of text with characters that do not print (a no-break space, a
  line separator) escapes them as Python does, so a list holding such text
  is written the same.

### Not supported

- Case rules and character classes of text that is not ASCII
  (`'é'.capitalize()`, `'١٢'.isdigit()`): refused with a message, because
  they need Unicode tables that are not carried here.

### Verification

- A new corpus fixture of string methods expands to the same bytes as the
  official xacro 2.1.1, and a new error case is rejected by both (58 cases).
- 3,375 method calls are compared with Python in the test suite
  (`scripts/str_golden.py`, regenerated and checked in CI): 3,277 identical
  results or exceptions of the same type, 98 documented refusals, all for
  text that is not ASCII.

## [1.3.0] - 2026-12-29

Validation: software tests only; nothing here touches a robot.

### Added

- **`%` formatting as Python does it.** `'%s_link_%02d' % (prefix, i)`,
  `'%8.3f' % x`, `'%-6d|' % n`, `'%+.2e' % v`, `'%x' % mask` and
  `'%(lower).2f' % limits` now work: the flags `-`, `+`, space, `#` and
  `0`, a width and a precision (digits or `*`), values by key from a
  dictionary, and the conversions `d i u o x X e E f F g G c s r a`. Before,
  only `%s %r %d %i %f %e %g` with an optional precision were understood,
  and a width or a flag stopped the expansion with "not all arguments
  converted". This is the only formatting a xacro file can use: the
  official xacro ends an expression at the first `}`, which rules out
  `str.format` fields and f-strings.

### Fixed

- Floats are rounded from their exact value, ties to even, in every form.
  `'%.0e' % 2.5` gave `3e+00` (Python: `2e+00`), `'%.1e' % 0.125` gave
  `1.3e-01` (`1.2e-01`), `'%.2f' % 1e22` failed to print the digits, and
  `'%g' % -0.0` lost its sign.
- A `%` format with a wrong or missing argument fails with Python's
  exception type and message.

### Verification

- A new corpus fixture of `%` formats expands to the same bytes as the
  official xacro 2.1.1, and two new error cases are rejected by both.
- 2,000 random formats and arguments are compared with Python in the test
  suite (`scripts/percent_golden.py`, regenerated and checked in CI);
  120,000 more were compared with Python 3.11 before the release, with no
  difference.

## [1.2.0] - 2026-12-29

Validation: software tests only; nothing here touches a robot.

### Added

- **Comprehensions, generator expressions and `lambda` in `${}`**, the
  constructs most often met in descriptions that the expression subset
  refused: `[prefix + str(i) for i in range(n)]`, filters and nested `for`s,
  unpacking (`for name, (lo, hi) in ...`), dict comprehensions,
  `' '.join(str(v) for v in xyz)`, `lambda` with defaults and closures.
  Properties and macro parameters are visible inside them, as in xacro.
- `sorted(key=, reverse=)` and `min` / `max(key=)`.
- Limits that Python does not have, so a model file cannot hang or crash
  the page: 2,000,000 comprehension steps and lambda calls per expression,
  and 200 nested lambda calls.

### Changed

- The corpus case that recorded `lambda` as "accepted by the official
  xacro, rejected by Robot Studio" is now an ordinary case with identical
  output; no such case is left. New cases: a comprehension and lambda
  fixture (identical byte for byte) and three errors that both tools
  report.

Still rejected: f-strings, set literals and set comprehensions, starred
arguments and parameters, the walrus operator.

## [1.1.0] - 2026-12-29

Validation: software tests only, as before; nothing here touches a robot.

### Added

- **`xacro.load_yaml()`**, the first item on the list of known gaps:
  descriptions that keep joint limits, calibration or kinematics in YAML
  now open, Universal Robots' `ur_description` among them. Mappings are
  dicts whose keys are also attributes (`cfg.limits.upper`), xacro's unit
  tags work (`!degrees`, `!radians`, `!meters`, `!millimeters`, `!inches`,
  `!foot`, each with an expression), and the YAML file is listed among the
  files the model was read from.
- A YAML reader without dependencies (`src/core/yaml.js`) that follows
  PyYAML, which the official xacro uses: block and flow collections, plain,
  quoted, literal and folded scalars, anchors, aliases, merge keys and the
  YAML 1.1 scalar rules. What it does not read (several documents, explicit
  keys, multi-line quoted scalars and a few more, listed in
  [docs/xacro.md](docs/xacro.md#not-supported-honest-list)) is refused with
  the file and line.
- Checks: 44 YAML documents compared with PyYAML's own output
  (`scripts/yaml_golden.py`, regenerated in CI), a corpus case that the
  official xacro and Robot Studio expand to the same bytes, and three error
  cases. Outside the test suite, all 17 robot types of
  `Universal_Robots_ROS2_Description` (`humble`, `b8de82c`) expand to the
  same bytes as the official xacro 2.1.1.

### Changed

- The Pages workflow's screenshot checks retry when the browser reports a
  network failure reaching the live site, and only then.

## [1.0.0] - 2026-11-25

Milestone 5, "Release polish": documentation, accessibility, a
performance budget and the upstream fixes. Validation: software tests;
simulation (labelled simulated); hardware none: no robot has been connected
and no robot bag has been read (milestone 4's criterion 7 is still open).

### Added

- Documentation pages for every feature (`docs/README.md`: getting
  started, model, builder, simulation, ROS 2, command line, keyboard and
  accessibility, xacro), with screenshots taken from the live site by a new
  `screenshots` job in the Pages workflow after each deploy.
- First run: a **Start here** panel over the 3D view on a plain visit
  (open or build a robot, simulate it, connect to ROS 2, one button each)
  and a four-step guided example that does each step in the page; **Start
  here**, **Docs** and **Source** in the header.
- `robot-studio studio [--ros URL] [--port N] [--no-open]`: serves the page
  on 127.0.0.1 only and opens it with the rosbridge address filled in; with
  `npx github:projectbin07-stack/robot-studio studio` no clone is needed. A
  page served from the computer reaches `ws://` on the local network without
  mixed-content blocking or a permission prompt (tested with Chrome 157 and
  Edge 158).
- The ROS 2 panel says what the browser will do with `ws://` from the https
  site (local network permission for IP addresses and `.local`, mixed
  content for other names) and when local network access was denied.
- Accessibility: the kinematic tree is a WAI-ARIA tree (one Tab stop, arrow
  keys, Home/End, Enter); visible focus on every control; the folder and
  world-file inputs are reachable with the keyboard; the template form keeps
  the focus after it re-renders. axe-core 4.14.0 (vendored, MPL-2.0, CI only)
  runs after every browser scenario, and keyboard-only scenarios run in both
  themes. On the development machine axe-core found 2 to 3 rules violated on
  3 to 16 elements per page state in 0.4.0 and none now
  ([docs/accessibility.md](docs/accessibility.md)).
- Performance budget: `scripts/large-model.mjs` generates a 200-link
  package with 51.0 MB of STL meshes; the CI browser job opens it and fails
  above 10 s. Measured: 2.8 s in CI (headless Chrome 157, SwiftShader),
  2.4 s on the development machine (headless Edge 158).
- Settings `estimators.mclOmni` (lidar-slam-lab's omnidirectional MCL motion
  model, on mecanum bases, default on) and `estimators.mclRecovery`
  (random-particle recovery, default off).
- Browser smoke test options `--axe`, `--keyboard`, `--tour`, `--shots`,
  `--max-open-ms`, `--grant-local-network`, `--theme`, `--close-welcome`;
  the fake rosbridge server's `--host`; `scripts/loopback-buffer.mjs`.

### Changed

- Vendored urdf-inspector v0.2.0 (was v0.1.1): its `meshExists` option
  reports `mesh-missing`, findings get their file from `XmlElement.source`,
  and the joint axes use `jointFrames`; the studio's own versions are gone.
- Vendored lidar-slam-lab v0.2.1 (was v0.1.0): scans carry the LiDAR mount
  as their origin (the studio's re-expressed scans are gone), the minimum
  range is lidar-slam-lab's, and the MCL estimate is taken before
  resampling.
- MCL tracks without random-particle recovery by default. MCL RMS over
  seeds 1 to 8 (development machine): TurtleBot3 in the corridor loop
  0.129 to 7.438 m before, 0.063 to 0.168 m now (seed 1 over 20 s: 5.455 m
  before, 0.120 m now); the mecanum template's square in the lab 0.231 to
  0.237 m before, 0.017 to 0.030 m now; the differential template's square
  0.131 to 0.155 m before, 0.027 to 0.075 m now; a replay of a differential
  run 0.200 m before, 0.021 m now. Simulation output, not measurements.
- rosbag-inspect v0.3.0 (was v0.2.0; per-topic Hz for MCAP, ROS 1 bags
  named, schema-v4 definitions); CI checks the rates on the exported bags.
- odobridge v0.2.0 (was v0.1.0) in the firmware cross-check: the same model
  with a declared, documented API.
- The golden digest and the bag and rosbridge fixtures were regenerated
  (estimates changed; the drive, sensors and telemetry did not).
- Contrast in both themes: the light theme's accent, warning and
  "simulated" badge colours are darker; text on the accent is dark in the
  dark theme.

### Fixed

- Closing the simulation or a replay left the 3D view empty: the camera
  stayed where the robot had driven. The view is framed on the model again.
- The template form moved the keyboard focus out of it after a parameter
  edit.

## [0.4.0] - 2026-11-25

Milestone 4, "ROS 2". Validation: software tests; simulation (bags,
replays and comparisons made from simulated runs are labelled simulated);
hardware none: no robot has been connected and no robot bag has been read.

### Added

- ROS 2 panel ([docs/ros2.md](docs/ros2.md)): a live robot over rosbridge
  with a rosbridge v2 client written from the protocol (subscribe,
  advertise, publish, call_service, status, fragments, reconnect);
  `/joint_states`, `/tf`, `/tf_static`, `/scan`, `/imu`, `/odom` and
  `robot_description` shown with the simulation's 3D layers, plots and HUD
  under a LIVE badge, the LiDAR at its `/tf_static` mount, scan matching on
  the robot's odometry, and a per-topic rate / age / rejected table. The
  address is checked and a link (`?ros=`) only pre-fills it.
- Driving a real robot: `/cmd_vel` from the keyboard, gamepad and touch
  teleop through a dead-man gate (explicit per-arming opt-in, 10 Hz while
  held, zero on release, blur, stale input, hide and disconnect, the last
  two disarming; speed capped at 10 to 100 % of the URDF wheel limit;
  "DRIVING A REAL ROBOT" banner).
- ROS 2 bag export: `robot-studio sim --bag`, `robot-studio bag`, and
  "Download ROS 2 bag" in the Simulate panel write rosbag2 directories
  (MCAP + `metadata.yaml`, CDR, Humble definitions) with `/tf_static`,
  `/tf`, `/odom`, `/scan`, `/imu`, `/joint_states`, `/cmd_vel`,
  `/firmware/wheel_state`, `/ground_truth` and `/robot_studio/source`
  (simulated: true).
- `robot-studio-bag` (`python/`): turns a ROS 2 bag into the recording
  format using rosbag-inspect v0.2.0 as a library; LaserScan arrays kept,
  inf / NaN / out-of-range as no return, LiDAR mount from `/tf_static`.
- Replay of recordings through the estimators and views (`robot-studio
replay`, "Replay a recording"), labelled Replay / SIMULATED data.
- Simulation vs recording (`robot-studio compare`, "Compare with the
  simulator"): a recording's `/cmd_vel` schedule on the simulator, compared
  through the firmware's ODOMETRY and WHEEL_STATE fields.
- Tests against an in-repo fake rosbridge server (RFC 6455 on
  `node:http`) with message fixtures from a simulated run; CI jobs for the
  Python companion, the bag round trip value by value, and ROS 2 Humble
  reading the exported bag (`ros2 bag info`, `rosbag2_py` + `rclpy`); the
  browser job drives the live view against the fake server and checks the
  Twists it received.

### Changed

- The recording's scans header carries the LiDAR mount, and `summary.json`
  the URDF's fixed joints, base height, drive pose and root frame offset
  (the golden digest changed for those two files only).
- The 3D simulation layer draws a view frame (`SimSession.frame()`), shared
  by simulation, replay and live robot.
- Version 0.4.0.

### Fixed

- A plot with no data labelled its axis "NaN".

## [0.3.0] - 2026-11-24

Milestone 3, "simulation". Validation: software tests; simulation results
are model output, labelled simulated everywhere; no hardware results.

### Added

- Simulation of the open or built robot (`src/core/sim/`, details in
  [docs/simulation.md](docs/simulation.md)): mecanum (four wheels) or
  differential (two) detected from the URDF by the vendored urdf-inspector;
  fixed 10 ms steps; deterministic for a seed.
- Drive mirrored from encoder-odometry-firmware v0.1.0: inverse kinematics,
  direction-preserving saturation, blended velocity estimator, per-wheel
  PI with feed-forward, anti-windup and slew limit, watchdog, SE(2) wheel
  odometry; its Python model's motor and exact-edge encoder plant; optional
  wheel slip and wheel radius error; ideal-wheel mode.
- Sensors at the URDF's sensor links (poses from forward kinematics): 2D
  LiDAR with lidar-slam-lab's ray caster against obstacles taller than the
  scan plane, minimum range and rate; IMU with gravity, rotation rate and
  centripetal acceleration and an error model from imu-calibration-lab's
  JSON export, Gazebo noise or defaults; 4x encoders; a depth camera point
  cloud. Gazebo `<sensor>` tags set LiDAR and IMU parameters.
- Estimators through the vendored lidar-slam-lab v0.1.0 modules: wheel
  odometry, odometry + scan matching with the occupancy grid built from the
  estimate, MCL; live and RMS errors against the truth.
- Worlds with heights (walls, boxes, cylinders): lidar-slam-lab's office,
  warehouse and loop, a lab and an empty room; a top-down world editor;
  worlds, routes and settings kept in the link and in the robot document
  (undoable `setSimulation` operation).
- Simulate panel: run, pause, reset, speed, routes (demo autopilot, square,
  spin), keyboard / gamepad / touch teleop; 3D layers for LiDAR rays and
  returns, the map, trajectories, MCL particles, the depth cloud and
  map/odom frames; following camera; HUD with errors, frame rate and
  measured step time; live plots of wheel speeds, twist, IMU and errors;
  recording download.
- CLI `robot-studio sim <robot|template>` with `--world`, `--route`,
  `--seconds`, `--seed`, `--out`, `--imu-cal`, `--set`, `--ideal`, `--json`:
  trajectory, LiDAR scans, IMU, the firmware's WHEEL_STATE and ODOMETRY
  telemetry, joint states, map and summary; byte-identical for a seed.
- Recording format with its planned mapping to ROS 2 topics (`/scan`,
  `/imu`, `/odom`, `/joint_states`, `/tf`, `/tf_static`).
- Tests against analytic results (IK/FK, strafe, saturation, encoder counts,
  IMU at rest and turning, LiDAR ranges, sensor poses), the estimator
  wrapper against lidar-slam-lab's own loop, determinism and a golden
  digest on every CI platform.
- CI: simulated wheel speeds against mecanum-kinematics'
  `inverse_saturated()`; every telemetry frame against
  encoder-odometry-firmware's Python model (new job); the estimators against
  lidar-slam-lab's CLI benchmark (new job, 18 of 18 rows identical); CLI
  determinism; a browser scenario that drives the mecanum and differential
  templates and checks movement, errors and plots.

### Changed

- lidar-slam-lab v0.1.0 is vendored next to urdf-inspector, with the same
  hash manifest and CI check.
- The browser smoke script waits for a new template robot correctly (it
  used to wait until its timeout), brings its tab to the front, and can use
  the GPU in a visible window (`--headed --gpu`). On Windows it now ends every
  browser process started with its profile directory; before, Edge's
  renderer and software-rendering GPU processes outlived each run.

## [0.2.0] - 2026-11-24

Milestone 2, "builder". Validation: software tests only; no simulation or
hardware results.

### Added

- Visual builder in the page: robots from templates (four-wheel mecanum
  base, differential base with caster, N-joint serial arm) with optional
  2D LiDAR, IMU, camera and depth camera mounts at user-chosen poses;
  any opened URDF/xacro/package can be imported as an editable robot.
- Properties panel for the selected link or joint (numeric fields): rename
  with reference propagation, re-parent keeping the world pose, add child,
  add sensor, duplicate and delete subtrees, joint type, axis and limits,
  origins, geometry, colour, mass and inertia.
- Inertia from geometry with urdf-inspector's `primitiveInertia` and
  `rotateTensor` (box, cylinder, sphere, mesh bounding box).
- Undo/redo of every edit (toolbar, Ctrl+Z, Ctrl+Y / Ctrl+Shift+Z), Delete
  key, checks re-run after every edit, autosave in local storage
  (`?s=builder` restores it).
- Exports: URDF; parametrised xacro for template robots (properties,
  sensor arguments, macros); mecanum-kinematics TOML through
  urdf-inspector's `mecanumToml`; ROS 2 description package zip
  (package.xml, CMakeLists.txt, urdf/, meshes/, launch/display.launch.py,
  rviz/display.rviz).
- CLI: `robot-studio new`, `robot-studio export`, `robot-studio templates`.
- Tests: every edit operation with undo/redo, rename propagation,
  templates (no errors or warnings), inertia, import/export round trips on
  the bundled examples and the golden corpus, package zip, autosave, a
  51-link edit timing.
- CI: the official xacro expands the exported template xacro (7 new golden
  cases); mecanum-kinematics v0.1.0 loads the exported TOML and its IK/FK
  are compared with Robot Studio's; exported packages are built with colcon
  and checked with check_urdf, ROS xacro, `ros2 launch --show-args` and
  robot_state_publisher in `ros:humble-ros-base`; the browser job creates a
  mecanum robot through the UI, edits a parameter, undoes it with Ctrl+Z,
  exports and reloads.

### Changed

- The 3D view keeps the camera when an edit redraws the model and reuses
  parsed meshes.
- `actions/upload-artifact` 6 -> 7 (Dependabot #1).

## [0.1.0] - 2026-11-24

Milestone 1, "open any robot model". Validation: software tests only; no
simulation or hardware results.

### Added

- xacro expansion in JavaScript (browser and Node): properties (lazy, scoped,
  blocks, default/remove/scope/lazy_eval), args and `$(arg)`, macros with
  defaults, `^`/`^|` inheritance, `*`/`**` block parameters, `xacro:if` /
  `xacro:unless`, includes with `$(find)`, namespaces, globs and `optional`,
  `xacro:element`, `xacro:attribute`, `xacro:call`, `$(eval)`, `$(env)`,
  `$(optenv)`, `$(cwd)`, `$(dirname)`, comment handling and xacro's output
  layout. Errors with file:line and macro/include trace.
- A safe evaluator for the Python expression subset used in `${}` with
  Python's int/float semantics and number formatting.
- Golden corpus of 38 cases compared with the official xacro 2.1.1 in CI: 14
  expansions byte-identical (including TurtleBot3 Burger/Waffle/Waffle Pi,
  the ROS URDF tutorial and ros2_control_demos RRBot), 2 equal except for
  1-ulp differences from `sin`/`cos`, 21 errors matched, 1 documented gap
  (lambda).
- Loading of a URDF or xacro file, a whole description folder or a zip
  (stored/deflate reader with CRC-32), with `package://` and relative mesh
  resolution and an install-layout fallback.
- three.js 3D view: STL, OBJ and COLLADA meshes (textures, unit scale, up
  axis as RViz), visual/collision switch, link frames, joint axes, centre of
  mass, click selection, joint sliders driving urdf-inspector's forward
  kinematics, shadows, light and dark themes, phone layout.
- urdf-inspector v0.1.1 checks on the expanded model with findings linked
  to the source file, the tree and the 3D selection; Robot Studio's own
  `mesh-missing`, `xacro-error`, `xacro-warning` and `file-fallback` findings.
- Kinematic tree, details panel, xacro argument form, expanded URDF
  download, URL state.
- Bundled examples: studio_mecanum (our own xacro model with LiDAR, IMU and
  depth camera), TurtleBot3 Burger, the URDF tutorial R2D2 and RRBot, with
  attribution.
- CLI: `robot-studio xacro` and `robot-studio check` with urdf-inspector's
  exit codes.
- Vendoring of urdf-inspector v0.1.1 and three.js 0.187.0 with a SHA-256
  manifest and a CI job that re-fetches and compares them.
- CI on Ubuntu and Windows with Node 22 and 24, xacro golden job, vendor
  integrity job, headless Chrome smoke test with WebGL, GitHub Pages
  deployment.
