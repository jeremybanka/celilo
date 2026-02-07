# Generating an Authentik API Token

Quick guide to create an API token for Mail Manager.

## Why Do You Need This?

Mail Manager uses the Authentik API to:
- Create users automatically
- Fetch user details (including aliases)
- Manage user attributes

Without an API token, these features won't work.

## Step-by-Step

### 1. Log in to Authentik

```
https://auth.example.net/if/admin
```

### 2. Navigate to Token Settings

1. Click your **user icon** in the top right corner
2. Select **Settings** from the dropdown menu
3. Click on the **Tokens** tab

### 3. Create a New Token

1. Click **Create Token** button
2. Fill in the form:

   **Identifier:** `mail-manager`
   - This is just a label for the token
   - Use any descriptive name you prefer

   **Intent:** Select `API` from dropdown
   - This grants API access
   - Do NOT select other intents

   **Expiring:**
   - Leave **unchecked** for a token that never expires
   - OR set an expiration date if you prefer

3. Click **Create**

### 4. Copy the Token

⚠️ **IMPORTANT:** You'll only see the token once!

The token will look like:
```
akapi_abc123def456...
```

**Copy it immediately** - you won't be able to see it again.

### 5. Add Token to Vault

```bash
# From your infrastructure repo root
ansible-vault edit ansible/inventory/secrets.yml --vault-password-file .vault_pass
```

Add this line to the file:
```yaml
authentik_api_token: "akapi_abc123def456..."
```

Save and exit (`:wq` in vim, or `Ctrl+X` in nano).

### 6. Verify Token Works

```bash
# Test the API with your token
curl -k -H "Authorization: Bearer YOUR_TOKEN_HERE" \
  https://auth.example.net/api/v3/core/users/ | jq
```

You should see a JSON response with user data.

## Testing in Mail Manager

```bash
# Launch Mail Manager
just mail-manager
```

If the token is configured correctly:
- You'll see the main menu (no error screen)
- You can create users
- You can view user details

If the token is missing:
- You'll see a startup error screen
- It will tell you the token is missing
- Follow the instructions to add it

## Troubleshooting

### "Token not found in vault"

**Problem:** Token not added to secrets.yml

**Solution:**
```bash
ansible-vault edit ansible/inventory/secrets.yml --vault-password-file .vault_pass
# Add: authentik_api_token: "your-token"
```

### "401 Unauthorized" when creating users

**Problem:** Token is invalid or expired

**Solution:**
1. Go back to Authentik → Settings → Tokens
2. Delete the old token
3. Create a new token
4. Update vault with new token

### "Cannot connect to Authentik"

**Problem:** Network issue or Authentik is down

**Solution:**
```bash
# Check Authentik is running
ssh root@10.0.20.30 "docker ps | grep authentik"

# Test connectivity
curl -k https://auth.example.net
```

### Lost the token?

**Problem:** Didn't copy the token before closing the dialog

**Solution:**
1. Delete the old token in Authentik UI
2. Create a new token
3. Copy it this time!
4. Add to vault

## Security Notes

- **Token grants full API access** - treat it like a password
- Store only in encrypted Ansible vault
- Never commit token to git
- Set expiration if you're concerned about security
- Regenerate periodically for best practice

## Alternative: Using manage-secrets

If you have the manage-secrets script set up:

```bash
just manage-secrets
```

The script will prompt you for `authentik_api_token` if it's missing.

## Quick Reference

```bash
# Generate token
# https://auth.example.net/if/admin → User Icon → Settings → Tokens → Create

# Add to vault
ansible-vault edit ansible/inventory/secrets.yml --vault-password-file .vault_pass

# Test token
curl -k -H "Authorization: Bearer TOKEN" https://auth.example.net/api/v3/core/users/ | jq

# Verify in Mail Manager
just mail-manager
```
