# Lab File Sharing System

A lightweight, zero-dependency local network file sharing web app for computer labs. The teacher uploads files from their computer, and students download them directly from their web browser—with live updates and no internet connection required.

## Quick Start

1. Double-click `start.bat` (or run `node server.js` in this folder).
2. Your browser will open the **Teacher Dashboard** at `http://localhost:7777/teacher`.
3. Drag and drop files (or click **Choose Files**) to share them.
4. Give students the **Student Browser Address** shown at the top of the Teacher Dashboard (e.g., `http://192.168.x.x:7777`).

## Features

- **Student View (`/`)**: Clean, searchable file list that updates automatically in real time when the teacher shares or removes files. Supports direct downloads and in-browser previews for PDFs, images, text, audio, and video.
- **Teacher Dashboard (`/teacher`)**: Upload and manage shared files with drag-and-drop, optional notes/instructions per file, live upload progress bars, and download counters.
- **Streaming Transfers**: Handles large files (videos, ZIP archives, installers) with minimal memory usage and supports HTTP Range requests.

## Lab Network / Windows Firewall Note

If students on other PCs cannot reach the server URL:
- Make sure the teacher PC and student PCs are on the same lab network (LAN/Wi-Fi).
- When Windows Defender Firewall prompts on first run, click **Allow access** for Private/Domain networks (or allow port `7777` inbound TCP).
