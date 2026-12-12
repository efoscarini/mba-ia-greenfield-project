---
subproject: backend
runner: jest+supertest
scope: phase-03-videos
si: SI-03.13
target_file: test/videos-playback.e2e-spec.ts
---

# Video Watch, Stream and Download Endpoints Test Plan

## Application Overview

A ready video is reachable by anyone through its unique URL: `GET /videos/{public_id}` returns its data, and `/stream`, `/download` and `/thumbnail` redirect to short-lived storage URLs, so the bytes never pass through the API and streaming uses HTTP range requests. This spec drives the whole pipeline: upload to storage, completion, processing by the worker, then playback.

## Test Scenarios

### 1. Full pipeline to a ready video

**Setup:** `beforeAll` bootstraps the AppModule as in `main.ts` and, in the same process, the WorkerModule consuming the test-prefixed queue; a short test video is generated with ffmpeg. `beforeEach` cleans videos, channels and users; a confirmed user is logged in.

#### 1.1. uploaded-video-becomes-ready

**Covers AC:** #1
**Source:** auto
**Last sync:** 2026-12-12T20:55:00Z

**Steps:**
  1. POST /videos, upload the file through the signed part URL, POST /videos/{public_id}/upload/complete
    - expect: 202
  2. Poll GET /videos/{public_id}/status until it leaves `processing`
    - expect: `status` `ready` and `duration_seconds` close to the generated video's duration
  3. GET /videos/{public_id} without a token
    - expect: 200 with `title`, `duration_seconds` and `metadata.width` / `metadata.height` of the generated video

#### 1.2. streams-with-range-requests

**Covers AC:** #2
**Source:** auto
**Last sync:** 2026-12-12T20:55:00Z

**Steps:**
  1. GET /videos/{public_id}/stream without a token
    - expect: 302 with a `Location` header
  2. GET the `Location` with `Range: bytes=0-1023`
    - expect: 206 with `Content-Range` `bytes 0-1023/<file size>` and 1024 bytes

#### 1.3. downloads-as-attachment

**Covers AC:** #3
**Source:** auto
**Last sync:** 2026-12-12T20:55:00Z

**Steps:**
  1. GET /videos/{public_id}/download
    - expect: 302
  2. GET the `Location`
    - expect: 200 with `Content-Disposition` starting with `attachment` and the original file name

#### 1.4. serves-thumbnail

**Covers AC:** #4
**Source:** auto
**Last sync:** 2026-12-12T20:55:00Z

**Steps:**
  1. GET /videos/{public_id}/thumbnail, then GET the `Location`
    - expect: 302, then 200 with `Content-Type` `image/jpeg` and a body starting with bytes FF D8

#### 1.5. invalid-file-ends-in-error

**Covers AC:** #5
**Source:** auto
**Last sync:** 2026-12-12T20:55:00Z

**Steps:**
  1. Upload a text file declared as `video/mp4` and complete it
    - expect: 202
  2. Poll GET /videos/{public_id}/status
    - expect: `status` `error` and `error_code` `INVALID_MEDIA`

### 2. Videos that are not ready

**Setup:** as group 1, with a draft that was never completed.

#### 2.1. not-ready-and-unknown

**Covers AC:** #5
**Source:** auto
**Last sync:** 2026-12-12T20:55:00Z

**Steps:**
  1. GET /videos/{public_id}, /stream, /download and /thumbnail for the draft
    - expect: 409 with `error` `VIDEO_NOT_READY` on each
  2. GET /videos/AAAAAAAAAAA/stream
    - expect: 404 with `error` `VIDEO_NOT_FOUND`
