# Replica of the closed RHEL 8.10 server described in .systeminfo.md.
# almalinux:8.10 is binary-compatible with RHEL 8.10 and needs no subscription.
FROM almalinux:8.10

ARG USER_NAME=plabon
ARG USER_UID=12345
ARG USER_HOME=/home/plabon

# Python 3.12 and the X11 / OpenGL / NSS libraries QtWebEngine loads at run time.
RUN dnf -y install python3.12 python3.12-pip \
      mesa-libGL mesa-libEGL mesa-libgbm mesa-dri-drivers libdrm \
      libxkbcommon libxkbcommon-x11 libxcb libX11 libX11-xcb libXext libXrender \
      libXcomposite libXdamage libXrandr libXfixes libXi libXtst libXcursor \
      libxshmfence xcb-util xcb-util-wm xcb-util-image xcb-util-keysyms \
      xcb-util-renderutil nss nspr alsa-lib cups-libs expat \
      fontconfig freetype dejavu-sans-fonts dejavu-serif-fonts dejavu-sans-mono-fonts \
      dbus-libs glib2 \
    && dnf clean all

# The Qt stack, pinned to the server's versions.
RUN python3.12 -m pip install --no-cache-dir \
      PyQt5==5.15.10 PyQt5-Qt5==5.15.2 PyQt5-sip==12.13.0 \
      PyQtWebEngine==5.15.6 PyQtWebEngine-Qt5==5.15.2

# The other tools the server has. Versions come from AlmaLinux 8.10, so tmux
# (2.7 here, 3.4 on the server) and vim (8.0 here, 9.1 on the server) differ.
RUN dnf -y module enable nodejs:20 \
    && dnf -y install tar gzip curl git sqlite vim-enhanced tmux \
      nodejs npm gcc-toolset-13-gcc gcc-toolset-13-gcc-c++ java-17-openjdk-headless \
    && dnf clean all \
    && ln -s /opt/rh/gcc-toolset-13/root/usr/bin/gcc /usr/local/bin/gcc \
    && ln -s /opt/rh/gcc-toolset-13/root/usr/bin/g++ /usr/local/bin/g++

# The container image ships coreutils-single; the server has full coreutils,
# whose /etc/profile.d/colorls.sh gives ll and coloured ls.
RUN dnf -y install --allowerasing coreutils && dnf clean all

# Accounts: an admin who owns the common folder, and several ordinary users.
RUN useradd -u 12300 -m kiteadmin \
    && useradd -u ${USER_UID} -d ${USER_HOME} -m ${USER_NAME} \
    && useradd -u 12346 -m alice \
    && useradd -u 12347 -m bob \
    && mkdir -p /proj/shared && chown kiteadmin: /proj/shared && chmod 755 /proj/shared

# Remove every way to install software, as on the closed server.
RUN rm -f /usr/bin/dnf* /usr/bin/yum /usr/bin/microdnf /usr/bin/pip* /usr/local/bin/pip*

COPY check-env.sh /usr/local/bin/check-env
COPY ship/ /opt/ship/

# The admin installs the app once into the common folder and puts it on everyone's PATH.
USER kiteadmin
RUN sh /opt/ship/deploy/install-shared.sh
USER root
RUN cp /opt/ship/deploy/paper-kite-path.sh /etc/profile.d/paper-kite.sh \
    && chmod 755 /usr/local/bin/check-env

USER ${USER_NAME}
WORKDIR ${USER_HOME}
