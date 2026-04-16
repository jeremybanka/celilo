set -x
# 1. Can technitium resolve externally via its configured upstream (100.100.0.1)?
docker compose -f docker-compose.test.yml -p $PROJECT exec dns-int bash -c 'dig @127.0.0.1 iamtheinternet.org +short +time=5'

# 2. Can technitium reach the upstream resolver directly?
docker compose -f docker-compose.test.yml -p $PROJECT exec dns-int bash -c 'dig @100.100.0.1 iamtheinternet.org +short +time=5'

# 3. Can technitium even ping the upstream?
docker compose -f docker-compose.test.yml -p $PROJECT exec dns-int bash -c 'ping -c1 -W2 100.100.0.1'

# 4. What's technitium's configured forwarder?
docker compose -f docker-compose.test.yml -p $PROJECT exec dns-int bash -c 'curl -s "http://127.0.0.1:5380/api/settings/get?token=test-api-token" 2>&1 | grep -i forwarder | head -5'
