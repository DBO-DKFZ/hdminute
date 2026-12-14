# Copy to /etc/profile.d/proxy.sh (outbound traffic must go through the DMZ proxy)
P=http://dmzproxy01.dkfz-heidelberg.de:3128
export http_proxy=$P https_proxy=$P HTTP_PROXY=$P HTTPS_PROXY=$P no_proxy=localhost,127.0.0.1
