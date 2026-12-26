---
title: Install
description: Install, update and remove the tool.
order: 1
category: Start
---

<!-- Starter page. Replace mycli and the addresses, and keep only the way your project ships. -->

## macOS and Linux

On a Mac you need Apple silicon.

```bash
curl -fsSL https://your-site/install.sh | sh
```

## Windows

Run the PowerShell script at `https://your-site/install.ps1`.

## npm

```bash
npm install -g @you/mycli
```

## Update

```bash
mycli upgrade           # or: npm install -g @you/mycli
mycli auto-update on    # optional: check for updates every day
```

## Remove

```bash
mycli auto-update off
rm "$(command -v mycli)"    # or: npm uninstall -g @you/mycli
```
