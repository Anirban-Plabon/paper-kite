# Paper Kite 2.0.0: closed RHEL server checklist

Work through four phases in order:

1. **Server:** record the facts.
2. **Laptop:** build a Docker copy of the server from those facts.
3. **Laptop:** test the app in that copy.
4. **Server:** ship the app and check it.

Browser mode needs only **Python 3.12 and its standard library**. The wheel bundles everything else and downloads nothing at run time. Desktop mode needs Qt system libraries, so don't plan on it for a closed server.

---

## Phase 1: On the real server (record the facts)

Log in as **the account that will run the app** and save this as `probe.sh`. It changes nothing; it writes only `/tmp/pk-probe`, which it then deletes.

```sh
#!/bin/sh
echo "== OS";        cat /etc/redhat-release; uname -r
echo "== Python";    for p in python3.12 python3; do command -v $p && $p --version; done
echo "== venv+pip";  python3.12 -m venv /tmp/pk-probe && /tmp/pk-probe/bin/python -m pip --version; rm -rf /tmp/pk-probe
echo "== User";      id; echo "HOME=$HOME"; echo "umask=$(umask)"
echo "== Home";      findmnt -no TARGET,FSTYPE,OPTIONS -T "$HOME"; df -h "$HOME"
echo "== Tmp";       findmnt -no TARGET,FSTYPE,OPTIONS -T /tmp;    df -h /tmp
echo "== Locale";    locale | head -3
echo "== Limits";    echo "nofile=$(ulimit -n) nproc=$(ulimit -u)"
echo "== SELinux";   getenforce 2>/dev/null || echo unknown
echo "== Tools";     for t in bash curl tar gzip sha256sum ssh firefox; do printf '%s: ' $t; command -v $t || echo MISSING; done
echo "== Display";   echo "DISPLAY=${DISPLAY:-none}"
echo "== Loopback";  python3.12 -c 'import socket; s=socket.socket(); s.bind(("127.0.0.1",0)); print("bind OK")'
```

Run it with `sh probe.sh > server-info.txt 2>&1`. If policy forbids taking the file out, copy the values into the sheet by hand.

Two more checks from **your workstation**:

- [ ] SSH forwarding works: `ssh -N -L 9999:127.0.0.1:22 user@server` stays open without errors.
- [ ] How files get onto the server (scp, approved media or a scan), and the maximum file size.

### Record sheet: each fact sets one Docker setting

| # | Fact (from `server-info.txt`) | Your value | Docker setting it controls |
|---|---|---|---|
| 1 | RHEL version (`/etc/redhat-release`) | e.g. 9.4 | `BASE=registry.access.redhat.com/ubi9/ubi:9.4` (use `ubi8` for 8.x) |
| 2 | `python3.12 --version` | e.g. 3.12.5 | `PY_PKG=python3.12`. **If it is missing, stop.** See the blockers section. |
| 3 | venv+pip: prints a pip version, or an error | ok / error | `KEEP_PIP=yes` or `no` |
| 4 | User name and UID (`id`) | e.g. ops, 1500 | `USER_NAME`, `USER_UID` (use `root` if the account is root) |
| 5 | `HOME` | e.g. /home/ops | `USER_HOME`, and the home tmpfs path |
| 6 | Home mount options | exec / noexec | Home tmpfs `exec` or `noexec` |
| 7 | Home free space | e.g. 2G | Home tmpfs `size=` |
| 8 | `/tmp` mount options | exec / noexec | `/tmp` tmpfs `exec` or `noexec` |
| 9 | `umask` | e.g. 0077 | `umask` at container start |
| 10 | `LANG` | e.g. en_US.UTF-8 | `-e LANG=` |
| 11 | `nofile` limit | e.g. 1024 | `--ulimit nofile=` |
| 12 | Tools marked MISSING | e.g. curl | `REMOVE_TOOLS="curl"` |
| 13 | SSH forwarding works? | yes / no | Access method: an SSH tunnel (yes), or a browser on the server (no) |
| 14 | SELinux mode, NFS home | | **Docker can't simulate these.** Check them on the server in phase 4. |

---

## Phase 2: On the laptop (build the copy)

### 2.1 Prepare

- [ ] Install Docker (Docker Desktop on Windows or macOS, or Docker Engine or Podman on Linux; Podman takes the same commands)
- [ ] The laptop has internet access for **building** only. Tests run with networking off.
- [ ] Make the exact bundle you will ship:

```sh
git clone https://github.com/Anirban-Plabon/paper-kite.git && cd paper-kite
rm -rf ship && mkdir ship && git archive v2.0.0 | tar -x -C ship
(cd ship && sha256sum dist/paper_kite-2.0.0-py3-none-any.whl > SHA256SUMS)
tar -czf paper-kite-2.0.0.tar.gz -C ship .
sha256sum paper-kite-2.0.0.tar.gz        # record this; the server must show the same value
```

### 2.2 `Dockerfile` (in the same folder as `ship/`)

```dockerfile
ARG BASE=registry.access.redhat.com/ubi9/ubi:9.4
FROM ${BASE}
ARG PY_PKG=python3.12
ARG USER_NAME=kite
ARG USER_UID=1001
ARG USER_HOME=/home/kite
ARG KEEP_PIP=yes
ARG REMOVE_TOOLS=""

# 1. Install only what the server has.
RUN dnf -y install ${PY_PKG} && dnf clean all \
 && { [ "${USER_NAME}" = root ] || useradd -u ${USER_UID} -d ${USER_HOME} -m ${USER_NAME}; }

# 2. If venv+pip failed on the server, make it fail here too.
RUN if [ "${KEEP_PIP}" = no ]; then \
      rm -rf "$(python3.12 -c 'import ensurepip,os;print(os.path.dirname(ensurepip.__file__))')"; fi

# 3. Remove tools the server lacks, and every way to install software.
RUN for t in ${REMOVE_TOOLS}; do rm -f "$(command -v $t)"; done; \
    rm -f /usr/bin/dnf* /usr/bin/yum /usr/bin/microdnf /usr/bin/pip*

COPY ship/ /opt/ship/
USER ${USER_NAME}
WORKDIR ${USER_HOME}
```

If UBI cannot install `python3.12` at your version, use `rockylinux:<same version>` or `almalinux:<same version>` as `BASE`.

### 2.3 Build and run with the sheet's values

```sh
docker build -t kite-target \
  --build-arg BASE=registry.access.redhat.com/ubi9/ubi:9.4 \
  --build-arg USER_NAME=ops --build-arg USER_UID=1500 --build-arg USER_HOME=/home/ops \
  --build-arg KEEP_PIP=yes --build-arg REMOVE_TOOLS="" .

docker run --rm -it --name kite \
  --network none --read-only \
  --tmpfs /tmp:rw,nosuid,noexec \
  --tmpfs /home/ops:rw,exec,uid=1500,gid=1500,size=2g \
  --ulimit nofile=1024:1024 \
  --cap-drop ALL --security-opt no-new-privileges \
  -e LANG=en_US.UTF-8 \
  kite-target bash -c 'umask 0077; exec bash'
```

### 2.4 Check the copy before testing the app

- [ ] `cat /etc/redhat-release` and `python3.12 --version` match sheet rows 1 and 2
- [ ] `python3.12 -m venv /tmp/x && /tmp/x/bin/python -m pip --version` gives the **same result** as on the server (row 3). Use `~/x` if `/tmp` is noexec.
- [ ] `id`, `echo $HOME`, `umask` and `locale` match rows 4, 5, 9 and 10
- [ ] `dnf` and `pip` are absent, and `python3.12 -c "import urllib.request as u; u.urlopen('https://pypi.org')"` **fails**, which shows there is no network

**Do not change the image to make the app pass.** If the copy differs from the server, fix the copy so it matches.

---

## Phase 3: On the laptop (test the app in the container)

| # | Test | Commands | Pass if |
|---|---|---|---|
| 1 | Checksum and install | `cp -r /opt/ship ~/paper-kite && cd ~/paper-kite && sha256sum -c SHA256SUMS && sh install.sh` | Prints `Paper Kite 2.0.0`, then `~/.local/bin/paperkite --version` works |
| 2 | No-install fallback, used if test 1 fails (no pip, or home is noexec) | `python3.12 -m zipfile -e /opt/ship/dist/paper_kite-2.0.0-py3-none-any.whl ~/pk-app` then `PYTHONPATH=~/pk-app python3.12 -m paperkite --version` | Prints the version |
| 3 | Unit tests | `cd ~/paper-kite && sh test.sh --check` | All OK |
| 4 | Server starts | `mkdir -p ~/Notes && paperkite --no-open ~/Notes &` then `python3.12 -c "import urllib.request,sys;print(urllib.request.urlopen(sys.argv[1]).status)" http://127.0.0.1:PORT/` | `200` |
| 5 | Edge cases | Non-ASCII note names, a read-only notes folder, a full disk (rerun with `size=5m`), a large vault, Ctrl+C then restart | Clear errors, no lost notes |
| 6 | Real UI | Rerun the container with `--network host` **instead of** `--network none` (this test only), start `paperkite --no-open ~/Notes`, and open the printed URL in the laptop browser. Create, edit, rename, search and paste an image, then restart and confirm that the changes were kept. | Everything works |

For test 6 on Docker Desktop, turn on **host networking** in Settings first.

Write down every failure, the fix you made in the code, and the new bundle checksum. **After any code change, rebuild the bundle and rerun all six tests.**

---

## Phase 4: Ship to the server and check it

- [ ] Transfer `paper-kite-2.0.0.tar.gz`, then run `sha256sum paper-kite-2.0.0.tar.gz` on the server. It must equal the phase 2 value.
- [ ] `mkdir ~/paper-kite && tar -xzf paper-kite-2.0.0.tar.gz -C ~/paper-kite && cd ~/paper-kite`
- [ ] Repeat phase 3 tests 1 (or 2), 3 and 4 on the server. They cover what Docker could not simulate: SELinux, NFS home and the real kernel.
- [ ] Open the UI through the tunnel:

```sh
ssh user@server 'paperkite --no-open ~/Notes'   # note PORT and TOKEN in the printed URL
ssh -N -L PORT:127.0.0.1:PORT user@server       # second terminal; SAME port on both sides
```

Then open `http://127.0.0.1:PORT/#TOKEN` exactly as printed. **`localhost` gets a 403 error.** The port changes every time the app starts, so open the tunnel after starting the app.

- [ ] Rollback is ready: `rm -rf ~/paper-kite ~/.local/bin/paperkite` removes the app. Notes are plain `.md` files and are never touched.

---

## Blockers and limits

| Situation | What it means | Action |
|---|---|---|
| No `python3.12` on the server | The app cannot run (it needs Python 3.12 or later; RHEL 8 ships 3.6 and RHEL 9 ships 3.9) | Ask the admins for the `python3.12` RPM, or ship a self-contained Python 3.12 if policy allows it |
| venv+pip fails, or home is `noexec` | `install.sh` fails | Use the no-install fallback (test 2). It has been verified. |
| SSH forwarding is disabled | You can't reach the UI from your browser | You need a browser on the server, such as Firefox over X11 or VNC |
| SELinux, NFS, the kernel | Docker uses the laptop's kernel | Check on the real server in phase 4, or on an offline RHEL VM (free Red Hat Developer subscription) |
