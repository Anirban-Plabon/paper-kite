# Puts the shared Paper Kite on PATH so users can type paper-kite.
# For every user (admin):  copy to /etc/profile.d/paper-kite.sh
# For one user:            add the two lines below to ~/.bashrc
# This is the only place the shared folder's path is written down.
PAPERKITE_HOME=/proj/shared/paper-kite
case ":$PATH:" in *":$PAPERKITE_HOME:"*) ;; *) export PATH="$PAPERKITE_HOME:$PATH" ;; esac
