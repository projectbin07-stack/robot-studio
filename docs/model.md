# Opening and checking a model

The viewer half of Robot Studio: open a robot description as it is, see it
in 3D, move its joints and read what urdf-inspector finds wrong with it.
Everything runs in the browser; nothing is uploaded. Validation: software
tests (xacro output compared with the official `xacro`, the bundled
examples opened in headless Chrome in CI); hardware does not apply here.

![The bundled studio_mecanum example in the light theme with base_link selected: tree, details, joint sliders and findings](img/live/model.png)

_Screenshot taken from the live site by the CI job `screenshots` (Pages
workflow) after the 1.0.0 deploy._

## Open a model

- **Drop** a URDF or xacro file, several files, a whole package folder or a
  `.zip` on the Model panel, or click it to choose files. **Open a folder…**
  picks a folder (browsers that support folder upload). Zips are read by the
  page's own zip reader (stored and deflate entries).
- When the drop holds several candidates, the best one opens (a
  `*.urdf.xacro` with a `<robot name=...>`); **File to open** switches.
- `package://name/...`, `$(find name)` and relative mesh paths resolve
  inside what you dropped, from each `package.xml`. A mesh that is not found
  is drawn as a magenta placeholder and reported as `mesh-missing` (a
  urdf-inspector check since its 0.2.0, fed by the page's file lookup).
- **Or an example:** studio_mecanum (written for this project, four xacro
  files, STL and OBJ meshes, illustrative), TurtleBot3 Burger (ROBOTIS,
  Apache-2.0), the ROS URDF tutorial robots (BSD-3-Clause) and
  ros2_control_demos RRBot (Apache-2.0), unmodified and attributed
  ([sources](../tests/corpus/SOURCES.md)).
- **xacro arguments** of the open file get a form; **Apply** re-expands.
  xacro is expanded in the page; what is and is not supported is in
  [xacro.md](xacro.md).

## The 3D view

three.js, Z up (REP 103). Drag to orbit, right-drag to pan, scroll to zoom,
click a part to select its link. The toolbar above the view:

| Control                   | What it does                                                    |
| ------------------------- | --------------------------------------------------------------- |
| Visual / Collision / Both | which geometry is drawn                                         |
| Frames                    | an axis triad at every link frame                               |
| Joint axes                | an arrow along each movable joint's axis, at the joint frame    |
| Centre of mass            | the whole robot's centre of mass at the current joint positions |
| Inertia                   | each link's inertia as a box ([below](#inertia-as-boxes))       |
| Fit view                  | frame the camera on the robot again                             |

Meshes: STL (binary and ASCII), OBJ (without `.mtl`) and COLLADA (`.dae`,
with colours and textures). Other formats are drawn as placeholders with a
finding.

### Inertia as boxes

**Inertia** draws, for every link that has one, the solid box of uniform
density with the link's mass and the link's moments of inertia: at the
centre of mass, turned onto the principal axes, in purple (the selected
link's in orange). Gazebo's inertia view draws the same box. The six
numbers of a tensor say little to the eye; a box can be held against the
link it belongs to. The page holds it against the link as well: a box that
no body inside the link's shapes can have is drawn in red, and a finding
says why ([red boxes](#red-boxes)).

| studio_mecanum: every box is its link                                                                                                                                                                                          | URDF tutorial robot: 0.001 kg m² for every link                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| ![studio_mecanum with the Inertia switch on: each purple box is the size of its link, and the details of base_link give its inertia as a box of 0.3 × 0.2 × 0.06 m, which is its collision box](img/inertia-mecanum-light.png) | ![The ROS URDF tutorial robot in the dark theme with the Inertia switch on: red cubes of 35 cm for the 50 g parts of the gripper, purple cubes of 2.4 cm on the body and legs of 10 kg; the sentence under the view says that 5 boxes are ones that no body inside their links' shapes can have; the selected gripper_pole has its cube in orange with red edges, and its details give a cube of 0.3464 m, which no body inside the link's shapes has, for a cylinder 2 cm thick and 20 cm long, with the findings inertia-implausible and inertia-exceeds-shapes](img/inertia-r2d2-dark.png) |

For principal moments I1 ≤ I2 ≤ I3 and mass m, the sides are:

```text
a = sqrt(6 (I2 + I3 - I1) / m)    along the axis of I1: the longest
b = sqrt(6 (I1 + I3 - I2) / m)    along the axis of I2
c = sqrt(6 (I1 + I2 - I3) / m)    along the axis of I3: the shortest
```

Each side squared is twelve times the variance of the mass along that
side: how far the mass lies from the centre of mass in that direction,
squared and averaged. So:

- **A box about as large as the link** is an inertia that fits. A solid box
  is its own box. A solid cylinder of radius r is a square of side 1.73 r,
  as long as the cylinder. A solid sphere of radius r is a cube of side
  1.55 r.
- **A box far larger than the link** is an inertia that is too large for
  the mass. No body is shorter than its box divided by 1.73 (that would be
  all of its mass at its two ends), so a box more than 1.73 times as long
  as the link is the inertia of no body of the link's size, and it is
  drawn in red. The usual causes: one number written for every link, a
  tensor in g cm² or kg mm² read as kg m², a mass in grams.
- **A box beside its link** has its centre where the link has no material:
  an inertial origin left at the link's origin, given in another frame, or
  with a sign wrong. The size of the box may still be right. It is red when
  its centre is outside the link's shapes, or so near their end that no
  body could be spread that far from there.
- **A box far smaller than the link** says that the mass sits close to the
  centre of mass. That may be so (a motor in a light shell). It is also how
  one number written for every link looks on a heavy link.
- **A box that is tilted against the link** comes from products of inertia
  or from an inertial origin that is turned. It is right for a part that is
  mounted at an angle, and wrong for a tensor that was computed in another
  frame.
- **No box** where a link has no inertial, no mass or no inertia, and where
  its tensor is the inertia of no body at all: a moment that is not
  positive, or one moment larger than the other two together. Apart from a
  link without an inertial, the findings say which (`missing-attribute`,
  `mass-nonpositive`, `inertia-not-pd`, `inertia-triangle`).

Below the view a sentence says how many links have a box, whose box is
the longest (a box of a metre on a small robot fills the view, and the
sentence says whose it is) and how many boxes are red. The **Details** of a
link give its box in numbers (**Inertia as a box**), next to its shapes,
and say so when it is a red one. The switch is kept in a copied link.

#### Red boxes

A box is red when no body inside the link's visual and collision shapes can
have the link's inertial. The selected link's box stays orange and keeps
red edges. One of two findings, both warnings, says why, with the direction
and the lengths that show it (each is one line; they are wrapped here):

- **`com-outside-shapes`: the centre of mass is outside the shapes.** A
  body's centre of mass lies within the body, so along every direction it
  lies between the two ends of the shapes.

  ```text
  centre of mass of link 'left_tip' is 0.06577 m outside the link's shapes:
  along the link's x axis they reach 0.06577 to 0.1226 m and it is at 0 m
  ```

- **`inertia-exceeds-shapes`: the mass would have to lie further out than
  the shapes reach.** Along a direction where the shapes reach from lo to
  hi and the centre of mass is at c, the variance of a body's mass is at
  most (hi - c)(c - lo): that is all of the mass at the two ends, balanced
  about c (the inequality of Bhatia and Davis). A side of the box, squared,
  is twelve times the variance, so there the box is at most

  ```text
  sqrt(12 (hi - c) (c - lo))
  ```

  long: 1.73 times the shapes when the centre of mass is in their middle,
  less the nearer it is to an end, nothing at the end itself.

  ```text
  inertia of link 'base_link' is more than a body inside the link's shapes
  can have: along the link's z axis they reach -0.0015 to 0.1415 m from the
  centre of mass, so the inertia box can be at most 0.08252 m long there
  (with 0.002442 m allowed at each end), and it is 0.13 m
  ```

The second example is TurtleBot3's chassis. Its box is as large as the
chassis, and its centre is the link's origin, 1.5 mm above the underside: a
body whose centre of mass is that low has nearly all of its mass that low,
and is not spread over 13 cm of height.

What is held against what:

- **The shapes** are the link's visuals and collisions together. A box, a
  sphere and a cylinder are taken as they are, a mesh as its bounding box
  (in the mesh's own frame, with the scale of the URDF). The bounding box
  contains the mesh, so what is found for it is true of the mesh.
- **The directions** are the link's three axes; then the axes of every
  shape and of the inertia box, and the line from the middle of the shapes
  to the centre of mass; then 48 directions spread evenly over half a
  sphere. The finding is taken from the first of these three sets that
  shows it: an axis of the link reads more easily than a direction between
  the axes. (Along a direction that is not one of its axes, the length of
  the box is the square root of twelve times the variance of its mass.)
- **Room for rounding.** The numbers of a file have some digits and no
  more. So the shapes count as longer at each end by a hundredth of the
  link's size: the diagonal of the box around the shapes and the link's
  origin (the box along the link's axes). A centre of mass is outside only
  when it is further out than that, and the most that a box can be is
  counted with it, as the finding says. The origin is part of the size
  because a position that is written with three digits is wrong by a part
  of itself: a small part far from its link's origin is placed no better
  than that, and what is small against that distance does little to how
  the link moves about its joint. And a side is too long only when its
  square is past the most by more than a twentieth of the square of the
  box's longest side.

What a red box proves, and what a box that is not red does not:

- A red box is a proof under one assumption: that the link's mass lies
  inside its shapes. Where a part is larger than what the file draws of it
  (a collision shape that leaves out an arm, a visual that is only a
  marker), the finding is about the shapes.
- A box that is not red has passed these directions and no more. It can
  still be the inertia of no body of its link, and it can be the inertia of
  a body that the link is not. A box that is small against its link, with
  its centre inside the shapes, is not red: a body can be like that.
- A centre of mass outside the shapes is the one finding of its link:
  where the mass is comes before how far it is spread. It is checked with
  no inertia tensor too, and with one that no body has.
- A link is passed over when it has no mass, no shapes, a shape without a
  size or a mesh that the view could not read.
- A file whose numbers have two significant digits can be reported for its
  rounding (see the numbers under "How it is checked").

The [command line](cli.md) checks the same for links whose shapes are
boxes, spheres and cylinders. It finds mesh files and does not measure
them, so it passes over a link that has a mesh, and says how many links
that leaves unchecked. The page measures the meshes that it has drawn, and
adds those links' findings when they have loaded: on the tutorial robot
four of the five, on TurtleBot3 two of the three.

Both findings come on top of urdf-inspector's `inertia-implausible`, which
compares the moments of a link that has a single box, sphere or cylinder
with the moments of that shape as a solid, and reports ten times more or
less. It also finds an inertia that is too small. It does not look at links
with several shapes or meshes, nor at where the centre of mass is.

What the boxes show on the bundled examples, whose files are unmodified:

| Example                    | Boxes                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| -------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| studio_mecanum, RRBot      | Every box is its link: a box is its own box, and a wheel of 4 cm radius is a square of 6.9 cm. None is red.                                                                                                                                                                                                                                                                                                                                                |
| TurtleBot3 Burger          | The wheels fit: a wheel's box is 6.6 cm across for a wheel of 6.6 cm, as it is for a wheel with more of its mass at the rim than a solid disc has. Three boxes are red. The caster (5 g) and the LiDAR (114 g) have 0.001 kg m² for every moment: cubes of 1.1 m and 23 cm on parts of 3 cm and 11 cm. The chassis's box is the size of the chassis and sits around the link's origin at its underside, half of it below the robot.                        |
| URDF tutorial robot (R2D2) | Every link has 0.001 kg m² for every moment: cubes of 2.4 cm for the body and the legs of 10 kg each, cubes of 35 cm for the parts of the gripper of 50 g each. Five boxes are red, all of the gripper: the pole and the two fingers for their cubes of 35 cm, the two finger tips for a centre of mass 6.6 cm outside their mesh. The cubes of 2.4 cm are not red: 10 kg in a lump that small is unlikely in a leg of 60 cm, and a body can be like that. |

Limits. A box says how the mass is spread, not what the part looks like: a
hollow part has a larger box than a solid one of the same shape, and many
bodies share one box. The boxes are drawn over the robot and are not hidden
by it; **Fit view** does not count them and a click goes through them. A
box longer than 40 times the robot's radius is drawn that long and no
longer (the view ends not far beyond, and a tensor in other units can make
a box of any length): the sentence under the view says how many are, and
the numbers stay what they are. At phone width the sentence is left out
while a simulation runs (its readout and the sticks need the room). What
red does and does not say is [above](#red-boxes).

How it is checked: `tests/inertiabox.test.js` has the boxes of the solids
whose inertia is known, 400 random boxes turned at random (the box comes
back on its axes, and the inertia of the box that is drawn is the tensor),
300 bodies of random point masses (each side squared is twelve times the
variance of the mass along it, and no side is more than 1.73 times the
body's extent), the tensors that give no box, and the boxes of the four
bundled examples.

`tests/inertiafit.test.js` has the red boxes:

- how far each shape reaches, against points of 300 random shapes;
- 500 bodies of random point masses inside random shapes, with the inertial
  in a random frame: none is reported. Nor is any of 2,000 such links whose
  every number is written with three significant digits;
- the most that a body can have, all of the mass at the two ends of a box:
  reported just past the margins and not before. A solid box is reported
  from about 3.3 times its inertia, a disc from 4.5 times, a ball from 5.6
  times;
- 600 inertials made larger or smaller and moved at random, two thirds of
  them reported: for each report the reach of the shapes is found again
  from points of the shapes, and the variance from the tensor;
- what is passed over, the texts of the findings, and the findings of
  every bundled example and builder template (none on the templates).

Tried more widely, outside the suite: 300,000 bodies inside shapes whose
sizes span three orders of magnitude, none reported. Of 100,000 of them
with the inertial written with six, four and three significant digits,
none; with two digits, 4,797. Of 100,000 links of less extreme proportions
(bodies of 4 to 43 masses, a third of them with all of the mass on the
surface) with every number of the link written with six, four and three
digits, none; with two, 417.

In CI, `browser-smoke.mjs --inertia` clicks the switch on the page in both
themes, once from a link that has it on:

- eight boxes and the sentence on studio_mecanum; switched off and on
  again, the view is the same pixel for pixel;
- a wheel turned by an eighth of a turn takes its box with it: the pixels
  that the boxes cover change, and they do not when nothing is turned;
- the selected link's box is the one in the colour of the selection, and
  the details give its size;
- in the builder, with real typing: the chassis's box is the chassis;
  twice the mass leaves the box and the picture as they were; a moment
  larger by 4 % gives a flatter box; a moment a hundred times larger gives
  none, and the sentence says so; moments of 1e200 kg m² give a cube of
  1e100 m, which is drawn as far as the view reaches (the whole view is
  tinted, the page logs no error); computed from the geometry again, the
  picture is what it was;
- every moment of the chassis four times as large: a box twice as long,
  0.6 m on a chassis of 0.3 m, is painted red (236,057 reddish pixels where
  there were 5,832), the sentence counts it and the finding has its lengths
  to the digit; computed from the geometry again, nothing is red and the
  picture is what it was.

`--expect-unfit` opens the bundled examples with the switch on and holds
the red boxes against a list: five links on the tutorial robot and three on
TurtleBot3, with their meshes measured, none on studio_mecanum and RRBot.
The sentence under the view and the selected link's details have to say the
same.

The handles scenario of the builder runs once more with the boxes drawn:
what a drag showed is the edited robot, pixel for pixel. (Tried once with
the boxes left out of the drag: 11,655 of 534,352 pixels differ, and the
scenario fails.)

## Panels

- **Kinematic tree:** links and joints as a tree. Click or press Enter to
  select; arrow keys move through it (see [keyboard](accessibility.md)).
- **Details:** for a link, its parent and child joints, the file and line
  it was defined in, its pose in the root frame at the current joint
  positions, mass, inertia (also [as a box](#inertia-as-boxes)) and every
  visual and collision; for a joint, its type, origin, axis, limits and
  mimic.
- **Joints:** one slider per movable joint within its limits (continuous
  joints ±π, prismatic joints in metres); mimic joints follow their source.
  The poses come from urdf-inspector's forward kinematics.
- **Findings:** urdf-inspector's 73 checks on the expanded model, sorted by
  severity, plus xacro errors and warnings, each link's inertial held
  against its shapes ([red boxes](#red-boxes)) and meshes the view could
  not read. Each names the file and line it came from (the file comes from
  urdf-inspector since 0.2.0) and selects its link or joint.
- **Expanded URDF:** the URDF the checks ran on, with a download button.

## Links, themes, phone

**Copy link** puts the example, xacro arguments, joint positions, selection,
view options, theme, an open simulation (world, route, settings) and a
rosbridge address in the URL; a link never connects to a robot by itself.
Files you opened yourself are never put in a link. **Theme** cycles
automatic, light and dark. Below 760 px the panels stack under the 3D view.

![studio_mecanum at phone width in the dark theme](img/live/phone.png)

## Large models

Performance budget (milestone 5): a generated package with 200 links and
200 binary STL meshes of 5100 triangles each (51.0 MB of meshes, a 51.2 MB
zip; `scripts/large-model.mjs`, not committed) must open in under 10 s in
the CI browser job, from handing the zip to the page until the model and
all its meshes are shown. Measured:

| Where                                                               | Open time |
| ------------------------------------------------------------------- | --------- |
| CI browser job, headless Chrome 157 on `ubuntu-latest`, SwiftShader | 2.81 s    |
| Development machine (Windows 11), headless Edge 158, SwiftShader    | 2.43 s    |

Every mesh is still loaded at once and there is no level of detail; a
model far beyond this budget will take proportionally longer.

## Limitations

- f-strings and set literals are not supported in `${}`, nor a few YAML
  features in files read by `xacro.load_yaml`
  ([xacro.md](xacro.md#not-supported-honest-list)).
- Floating and planar joints have no sliders (urdf-inspector's FK shows
  them at their origin).
- The camera is framed on rough bounds first and re-framed when the meshes
  have loaded; helper sizes use the rough size.
