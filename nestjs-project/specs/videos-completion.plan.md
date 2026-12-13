---
subproject: backend
runner: jest+supertest
scope: phase-03-videos
si: SI-03.10
target_file: test/videos-completion.e2e-spec.ts
---

# Video Upload Completion and Status Endpoints Test Plan

## Application Overview

After sending every part to storage, the owner calls `POST /videos/{public_id}/upload/complete`: the API checks the parts in storage, closes the multipart upload, moves the video to `processing` and publishes the processing job. The call is idempotent. `GET /videos/{public_id}/status` lets the owner follow the status.

## Test Scenarios

### 1. POST /videos/{public_id}/upload/complete

**Setup:** `beforeEach` cleans videos, channels and users and drains the test-prefixed queue; the AppModule is bootstrapped as in `main.ts`; a confirmed user is logged in and starts a 1-part draft.

#### 1.1. completes-uploaded-video

**Covers AC:** #1
**Source:** auto
**Last sync:** 2026-12-12T20:55:00Z

**Steps:**
  1. Upload part 1 through its signed URL, then POST /videos/{public_id}/upload/complete
    - expect: 202 with `status` `processing`
    - expect: the `videos` row has status `processing` and `upload_id` null
    - expect: the `video-processing` queue holds one job whose id is the video id

#### 1.2. repeated-completion-is-idempotent

**Covers AC:** #1
**Source:** auto
**Last sync:** 2026-12-12T20:55:00Z

**Steps:**
  1. Call POST /videos/{public_id}/upload/complete twice after the upload
    - expect: both answers are 202 with `status` `processing`
    - expect: the queue still holds exactly one job for the video

#### 1.3. rejects-incomplete-upload

**Covers AC:** #2
**Source:** auto
**Last sync:** 2026-12-12T20:55:00Z

**Steps:**
  1. POST /videos/{public_id}/upload/complete without uploading any part
    - expect: 409 with `error` `UPLOAD_INCOMPLETE`
    - expect: the video is still `draft`

### 2. GET /videos/{public_id}/status

**Setup:** as group 1.

#### 2.1. owner-sees-status

**Covers AC:** #3
**Source:** auto
**Last sync:** 2026-12-12T20:55:00Z

**Steps:**
  1. The owner calls GET /videos/{public_id}/status on a draft
    - expect: 200 with `status` `draft` and `error_code` null

#### 2.2. other-user-is-denied

**Covers AC:** #3
**Source:** auto
**Last sync:** 2026-12-12T20:55:00Z

**Steps:**
  1. A second user calls GET /videos/{public_id}/status
    - expect: 403 with `error` `VIDEO_ACCESS_DENIED`
