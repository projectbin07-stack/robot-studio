#!/usr/bin/env bash
# Build and check the ROS 2 description packages exported by Robot Studio.
# Runs inside the official ros:humble-ros-base image (see the ros2-package
# job in .github/workflows/ci.yml) with the exported zips mounted at /pkgs:
#   colcon build, check_urdf (urdfdom's parser) on every URDF, the official
#   ROS xacro on every exported xacro, the launch file loaded by ros2 launch,
#   the RViz configuration read by a YAML parser, and robot_state_publisher
#   started on each URDF.
# RViz and joint_state_publisher_gui are not in ros-base, so the launch file
# is loaded (its Python runs), not launched.
#
# One of the packages comes from tests/fixtures/hostile_names.urdf, a model
# whose robot name closes a Python string and calls print("INJ"+"ECTED"), and
# whose link names are YAML that says something else. A name is data: the
# word is printed nowhere, and the fixed frame RViz is given is the link.
set -euo pipefail

apt-get update -qq
DEBIAN_FRONTEND=noninteractive apt-get install -y -qq liburdfdom-tools ros-humble-xacro > /dev/null
set +u
source /opt/ros/humble/setup.bash
set -u

# The check for a name that ran as code can fail: a launch file with the name
# written into it as code prints the word when ros2 launch loads it.
cat > /tmp/control.launch.py << 'PY'
from launch import LaunchDescription


def generate_launch_description():
    name = "r"+str(print("INJ"+"ECTED"))[:0]+""
    return LaunchDescription([])
PY
ros2 launch /tmp/control.launch.py --show-args > /tmp/control.log 2>&1 || true
if ! grep -q "INJECTED" /tmp/control.log; then
  cat /tmp/control.log
  echo "the control did not print its word: the check below would pass whatever a launch file does"
  exit 1
fi

mkdir -p /ws/src
for z in /pkgs/*.zip; do python3 -m zipfile -e "$z" /ws/src; done
cd /ws
if [ ! -d src/r_str_print_inj_ected_0_description ]; then
  ls src
  echo "the package of the model with hostile names is not among the exported ones"
  exit 1
fi
colcon build --event-handlers console_cohesion+
set +u
source install/setup.bash
set -u

for pkg in $(ls src); do
  echo "=== $pkg"
  share="$(ros2 pkg prefix "$pkg")/share/$pkg"
  ls -R "$share"
  for u in "$share"/urdf/*.urdf; do check_urdf "$u"; done
  for x in "$share"/urdf/*.urdf.xacro; do
    [ -e "$x" ] || continue
    xacro "$x" > /tmp/expanded.urdf
    check_urdf /tmp/expanded.urdf
  done
  if ! ros2 launch "$pkg" display.launch.py --show-args > /tmp/launch.log 2>&1; then
    cat /tmp/launch.log
    echo "ros2 launch could not load the launch file of $pkg"
    exit 1
  fi
  cat /tmp/launch.log
  if grep -q "INJECTED" /tmp/launch.log; then
    echo "a name of the model ran as code when the launch file of $pkg was loaded"
    exit 1
  fi
  # RViz reads its configuration as YAML: the fixed frame is the URDF's root link, whatever its name.
  python3 - "$share" << 'PY'
import glob
import sys
import xml.etree.ElementTree as ET

import yaml

share = sys.argv[1]
robot = ET.parse(sorted(glob.glob(share + "/urdf/*.urdf"))[0]).getroot()
children = {j.find("child").get("link") for j in robot.findall("joint")}
roots = [link.get("name") for link in robot.findall("link") if link.get("name") not in children]
assert len(roots) == 1, roots
for path in glob.glob(share + "/rviz/*.rviz"):
    with open(path, encoding="utf-8") as f:
        config = yaml.safe_load(f)
    fixed = config["Visualization Manager"]["Global Options"]["Fixed Frame"]
    assert fixed == roots[0], (path, fixed, roots[0])
    print(f"{path}: the fixed frame is the root link, {fixed!r}")
PY
  urdf=$(ls "$share"/urdf/*.urdf | head -n 1)
  # The description goes in a parameter file: rcl does not take multi-line XML in -p.
  python3 - "$urdf" > /tmp/rsp.yaml << 'PY'
import sys

import yaml

with open(sys.argv[1], encoding="utf-8") as f:
    text = f.read()
print(yaml.safe_dump({"robot_state_publisher": {"ros__parameters": {"robot_description": text}}}))
PY
  set +e
  timeout 6 ros2 run robot_state_publisher robot_state_publisher \
    --ros-args --params-file /tmp/rsp.yaml > /tmp/rsp.log 2>&1
  code=$?
  set -e
  cat /tmp/rsp.log
  test "$code" -eq 124 # still running when stopped: it accepted the description
  grep -q "got segment" /tmp/rsp.log # it parsed the links
  if grep -qiE "error|failed" /tmp/rsp.log; then
    echo "robot_state_publisher reported an error for $pkg"
    exit 1
  fi
done
echo "all packages built and checked"
