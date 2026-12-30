# The builder

Since 0.2 Robot Studio can create and edit robots, not only open them. This
page describes what the builder does, the formats it writes and how each
export is checked. Validation tiers as everywhere in this project: everything here
is **software-tested**; nothing has been run on a robot.

![The mecanum template in the builder with the front left wheel selected: the Properties panel with its joint and inertial fields](img/live/builder.png)

_Screenshot from the live site (Pages workflow, `screenshots` job), taken
at 1.0.0: the handles on the selected link came in 1.7.0 and are shown
[below](#handles-in-the-3d-view)._

## Starting a robot

- **From a template** (Build panel): pick a template, set its parameters,
  _Create from template_. While the robot is unchanged since it was
  generated, editing a parameter regenerates it (one undo step).
- **From an opened model**: open any URDF, xacro file, package folder or zip
  (or an example) and click _Edit the open model_. The expanded URDF is
  imported; xacro macros and properties are not kept (the import is of the
  expansion). Mesh files keep resolving from the opened files.
- **Restore**: the working robot is saved in this browser's local storage
  after every edit. `?s=builder` (or _Restore autosaved robot_) brings it
  back after a reload. It is never uploaded; if storage is blocked or full
  the builder works without it. Mesh files are not stored, so an imported
  model shows placeholders after a reload until its package is opened again.

## Templates

| Template  | Structure                                                                                                                                                                                                                                                       | Parameters                                                                                                                                |
| --------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| `mecanum` | `base_footprint` on the ground, `base_link` box at wheel-axle height, four wheels `front_left`, `front_right`, `rear_left`, `rear_right` on continuous joints about +y (a positive speed drives forward), rollers drawn in an "X" seen from above (visual only) | chassis size, mass and height, wheel radius, width and mass, wheelbase (2 lx), track (2 ly), wheel speed and torque limits, rollers drawn |
| `diff`    | as above with `left_wheel`, `right_wheel` and a spherical `caster_link` that touches the ground                                                                                                                                                                 | as above plus axle position, caster radius, position and mass                                                                             |
| `arm`     | massless `world` root, cylinder `base_link`, N cylinder segments on revolute joints with axes z, y, y, z, y, z (repeating), `tool0` flange                                                                                                                      | number of joints (1 to 50), base and segment size and mass, joint limit, torque and speed limits                                          |

Every template has optional sensor mounts placed by the user (position and
roll/pitch/yaw): 2D LiDAR (`lidar_link`), IMU (`imu_link`), camera
(`camera_link` + `camera_optical_frame`) and depth camera
(`depth_camera_link` + `depth_camera_optical_frame`). On the arm, cameras
mount on `tool0`, LiDAR and IMU on `base_link`. Sensors are links tagged
with a sensor kind; URDF has no sensor element, so the tag is Robot Studio
metadata (guessed from link names on import). Default dimensions and masses
are illustrative, not those of any real robot.

All template robots, with every combination tested
(`tests/builder-templates.test.js`), have **no errors and no warnings** from
urdf-inspector's checks, including `inertia-axes`.

## Editing

Select a link or joint in the 3D view or the tree. The Properties panel
edits it with numeric fields, and the handles in the 3D view move or turn
its joint by dragging ([below](#handles-in-the-3d-view)):

- link: rename (every reference follows: joints, mimics, `<gazebo
reference>`, `<transmission>`/`<ros2_control>` joint names, frame names in
  plugin text), sensor tag, add child, add sensor, duplicate (with its
  subtree), delete (with its subtree);
- its parent joint or a selected joint: name, type, parent link (re-parent;
  the link keeps its place in the world), origin xyz/rpy, axis, limits;
- inertial: mass (scales the tensor), centre of mass, the six tensor terms,
  the box that they amount to (**As a box**, not a field: the size of the
  [inertia box](model.md#inertia-as-boxes) that the view's **Inertia**
  switch draws), _Compute inertia from geometry_;
- each visual and collision: shape (box, cylinder, sphere, mesh), size,
  origin, colour.

Every edit is one typed operation (`src/core/builder/ops.js`) applied to a
copy of the document; invalid edits are refused with a reason and change
nothing. Undo/redo: toolbar or Ctrl+Z / Ctrl+Y (Ctrl+Shift+Z); Delete
removes the selected link. After every edit, undo and redo the document's
URDF goes through the same `loadModel()` as an opened file, so the findings
are exactly urdf-inspector's. On a 51-link arm an edit plus all checks takes
a median of 10 ms on the development machine and 16 to 19 ms on the CI runners (20 edits, Node; the test prints it).

### Handles in the 3D view

While a robot is edited, the selected link (or joint) carries handles at
its joint's origin. The edit bar chooses which: **Move** (the default),
**Rotate** or **No handles**. Red, green and blue are x, y and z, as the
frames are drawn.

| Handles | Dragging one                                                                                                                             | Steps                  |
| ------- | ---------------------------------------------------------------------------------------------------------------------------------------- | ---------------------- |
| Arrows  | moves the joint's origin along one axis of the **parent link's** frame: one arrow changes one number of `xyz`                            | 1 mm; with Shift, 1 cm |
| Rings   | turns the joint frame about one of **its own** axes; of roll, pitch and yaw, what the turn leaves as it was stays the number that it was | 1°; with Shift, 15°    |

![An arrow being dragged: the front left wheel of the mecanum template follows the pointer, and the edit bar reads "front_left_wheel_joint: x 0.149 m (+0.049)"](img/builder-handles-move-light.png)

![A ring being dragged: the LiDAR turning about its own z axis, the yaw shown in the edit bar and in the Origin fields](img/builder-handles-rotate-dark.png)

_Both taken while the handle was held, by `scripts/browser-smoke.mjs
--gizmo --gizmo-shots` in headless Edge with software rendering, on the
development machine._

- **A drag is one edit.** The links below the joint follow the pointer, and
  the edit bar and the Origin fields show the numbers as they change. The
  robot itself changes when the pointer is let go, as one step that Ctrl+Z
  undoes ("move" or "turn" and the joint's name). **Escape** drops a drag.
  A press that is let go where it was changes nothing.
- **What a drag writes is a number someone would have typed.** A move lands
  on a step of the coordinate itself: 0.1234 m dragged a little forward
  becomes 0.124, not 0.1244 (less than half a step is no move). A turn is a
  whole number of steps from where the joint was, written to six decimals
  as the fields write it.
- The handles keep their size on the screen, are drawn over the robot and
  take a press before the camera does. Everywhere else the view orbits,
  pans, zooms and selects as before. A finger takes a handle from further
  away than a mouse does.
- A number typed into a field and not entered yet is entered when a handle
  is pressed, as a click anywhere else enters it.
- An arrow that points at the camera and a ring seen from its edge (within
  3° of the line of sight) are not dragged: the page says so and asks for
  the view to be turned. An arrow dragged past the point where its line
  vanishes on the screen stays where it was.
- No handles on the root link (it has no joint), and none while the view
  shows a simulation, a live robot or a replay. A handle that is held when
  one of these begins is let go of, and nothing is edited.
- With the keyboard: the handles are for a pointer; the Origin fields make
  the same edits, and Move, Rotate and No handles are ordinary buttons.

Limits: the handles move and turn **joint origins** only (the origins of
visuals, collisions and inertials have their fields); one axis at a time
(no dragging in a plane, no free turning); the inertia boxes go with their
links during a drag, the centre of mass marker and the findings follow
when the drag is let go; which handles are shown is not remembered after a
reload.

How it is checked: `tests/builder-gizmo.test.js` has the geometry (the
pointer's place along a line and around an axis for random lines, rays and
axes; a turn against rotation matrices; what moves against forward
kinematics of an edited robot). In CI, `browser-smoke.mjs --gizmo` drags
the handles in headless Chrome with real mouse events and reads the result
from the URDF the page shows: an arrow moves one number, onto its step, as
one edit; the arrow ends under the pointer; **what the view showed while
the arrow was held is, pixel for pixel, the view of the edited robot**;
undo restores the URDF and the view; Shift, Escape, a click, a finger, a
number typed and not entered, an edit that arrives while a handle is held;
a quarter turn of each ring, compared with rotation matrices, on a frame
that is turned already; an arrow under a turned parent; the camera beside
the handles; when no handles are shown; and an arrow that is held when a
simulation begins.

## Inertia from geometry

_Compute inertia_ uses urdf-inspector's `primitiveInertia` (solid box,
cylinder, sphere; a mesh counts as a solid box filling its bounding box,
measured by the 3D view once the mesh is drawn) for the first collision
shape, else the first visual. The centre of mass is put at the shape's
centre, the `<inertial>` frame is not rotated, and the tensor is rotated
from the shape frame with urdf-inspector's `rotateTensor`, so a wheel whose
cylinder is rolled by pi/2 gets `iyy = m r^2 / 2`. The tests check that the
un-rotated tensor is flagged by `inertia-axes` and the computed one is not.

With the view's **Inertia** switch on, the result can be seen: the
[inertia box](model.md#inertia-as-boxes) of a box is that box, and a
tensor typed by hand shows at once when it is the inertia of something
else. A new mass scales the tensor and so leaves the box as it is. A
tensor or a centre of mass that no body inside the link's shapes can have
turns the box [red](model.md#red-boxes) and adds a finding as it is typed;
_Compute inertia from geometry_ takes both away. What the builder makes
from a template has none.

## Exports

| Export                  | What it is                                                                                                                                                                                                                                                                                                                                                                                            | How it is checked                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| ----------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| URDF                    | links, joints, materials and the carried-through elements (`<gazebo>`, `<transmission>`, `<ros2_control>`, ...), each link followed by its parent joint, origins always written                                                                                                                                                                                                                       | round trip on every bundled example and every URDF of the golden corpus: open, import, export, open again gives the same model (urdf-inspector's reading of it) and the same findings; a second export is byte-identical                                                                                                                                                                                                                                                                                                     |
| xacro                   | for an unchanged template robot: every dimension, mass and pose is a `xacro:property`, each sensor a `xacro:arg` (`use_lidar`, `use_imu`, `use_camera`, `use_depth_camera`), wheels, rollers and arm segments are macros, inertias are written as formulas. After manual edits: the URDF in a xacro file, marked as not parametrised                                                                  | expanded by Robot Studio's xacro in the tests and by the official `xacro` 2.1.1 in the CI golden job (7 cases, including sensor arguments); both equal the exported URDF                                                                                                                                                                                                                                                                                                                                                     |
| mecanum-kinematics TOML | urdf-inspector's `mecanumToml` on the wheels it measures: `wheel_radius`, `half_length` (lx), `half_width` (ly), `max_wheel_speed`, `wheel_order`; roller angle 45 deg assumed                                                                                                                                                                                                                        | CI installs mecanum-kinematics from its public tag `v0.1.0`, loads each exported TOML with `RobotConfig.from_toml`, compares r, lx, ly with the template parameters, and compares its inverse kinematics for 5 twists with Robot Studio's (computed from the wheel positions measured in the URDF) and its forward kinematics with the original twists: agreement to 2e-15 (`scripts/mecanum_interop.py`)                                                                                                                    |
| ROS 2 package (.zip)    | `package.xml` (format 3), `CMakeLists.txt` (ament_cmake), `urdf/` (URDF, plus the xacro for template robots), `meshes/` (mesh files copied from the opened files, URIs rewritten to `package://<pkg>/meshes/`), `config/mecanum_kinematics.toml` for mecanum bases, `launch/display.launch.py` (robot_state_publisher, joint_state_publisher_gui or joint_state_publisher, RViz), `rviz/display.rviz` | CI exports the three templates and the studio_mecanum example (with meshes) and, in the official `ros:humble-ros-base` image, builds them with `colcon`, runs `check_urdf` on every URDF, expands every xacro with ROS's `xacro` and checks it, parses the launch file with `ros2 launch --show-args` and starts `robot_state_publisher` on each URDF. RViz and joint_state_publisher_gui are not in that image, so the launch file is not run to the end. Set the maintainer and licence in `package.xml` before publishing |

The differential template has no TOML export: mecanum-kinematics models
four-wheel mecanum bases only, and a differential base is not one.

### Names in exported files

A robot's name, and the names of its links, joints and mesh files, come
from the model, and a model may come from anyone. In an exported package
they are data everywhere:

- **The package's name** is made from the robot's as
  [REP 144](https://www.ros.org/reps/rep-0144.html) asks: lower case
  letters and digits with single `_` between them, a letter first, at most
  80 characters of the robot's name, then `_description` (`R2-D2` gives
  `r2_d2_description`; a name with nothing usable gives
  `robot_description`). The page's field and `packageName` take another
  name.
- **File names** keep letters, digits, `_`, `-` and `.`; anything else
  becomes `_`, and a note says so when the robot's name is not a file name.
  No name can put a file outside the package's folder, and the zip writer
  refuses a path that would.
- **The launch file** has the package and the URDF file as Python string
  literals of those safe names. Before 1.6.0 the robot's name stood there
  as it was, and a robot called `r"+str(print("x"))[:0]+"` ran that code
  on `ros2 launch`.
- **The RViz configuration** has the root link as a YAML string that reads
  back as the link's name: in quotes unless it is a plain word, and a
  plain word that YAML takes for something else (`null`, `true`, `Yes`,
  `off`) is quoted too. Before 1.6.0 a root link called `null` was written
  as YAML's null, not as a name. `package.xml` and the URDF have names as
  XML text, the README in a code span.
- **Meshes**: of the files a model names as its meshes, only those with a
  mesh extension are copied (`.stl`, `.dae`, `.obj`, `.glb`, `.gltf`,
  `.ply`), under names that are file names. A mesh the model names by a
  path outside the robot's own folder is copied too, and a note lists what
  came from elsewhere, to be checked before the package is shared. Before
  1.6.0 `export -f package` copied whatever file a `<mesh filename>` named,
  a private key as readily as a mesh.
- **Comments**: `--` cannot stand inside an XML comment, so a template
  robot whose name contains `--` gets `this_file.urdf.xacro` in the header
  of its xacro export where the file's name would be. Before 1.6.0 that
  export was not well-formed XML and neither the official xacro nor Robot
  Studio could read it back.

CI exports `tests/fixtures/hostile_names.urdf`, a model whose robot name
is such Python and whose link names are YAML that says something else,
builds the package with colcon, loads its launch file with `ros2 launch`
(the word the name would print must not appear, and a control launch file
with the name written as code must print it) and reads the RViz
configuration with a YAML parser (the fixed frame must be the root link).

## From the command line

```console
$ node bin/robot-studio.js templates                     # templates and parameters with defaults
$ node bin/robot-studio.js new mecanum --set wheel_radius=0.05 --set lidar_xyz=0.1,0,0.08 -o bot.urdf
$ node bin/robot-studio.js new mecanum -f xacro -o bot.urdf.xacro
$ node bin/robot-studio.js new mecanum -f toml
$ node bin/robot-studio.js new arm --set dof=6 --set camera=true -f package -o arm.zip
$ node bin/robot-studio.js export my_robot.urdf.xacro use_camera:=false -f package -o my_robot.zip
```

## Code

```
src/core/builder/document.js   RobotDoc (plain JSON), names, tree helpers, sensor guess
src/core/builder/ops.js        typed edit operations, validation, rename propagation
src/core/builder/editor.js     history (undo/redo, 200 steps) and checks via loadModel()
src/core/builder/inertia.js    inertial from a shape (urdf-inspector's formulas)
src/core/builder/urdf.js       RobotDoc <-> URDF
src/core/builder/templates.js  templates: document generator and xacro writer
src/core/builder/actions.js    multi-step actions (add child, add sensor) as one undo step
src/core/builder/gizmo.js      geometry of dragging a joint's origin (no three.js, no DOM)
src/core/builder/drive.js      mecanum TOML (urdf-inspector) and IK/FK from measured wheels
src/core/builder/export.js     xacro export, ROS 2 package
src/core/builder/storage.js    autosave format
src/core/zipwrite.js           stored zip writer
src/ui/builder.js              template form and properties panel
src/ui/gizmo.js                the handles in the 3D view: drawing, pointer, preview
```
