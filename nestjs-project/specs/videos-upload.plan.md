---
subproject: backend
runner: jest+supertest
scope: phase-03-videos
si: SI-03.7
target_file: test/videos-upload.e2e-spec.ts
---

# Video Upload Start Endpoints Test Plan

## Application Overview

An authenticated user starts a video upload with `POST /videos`: the API pre-registers the video as a draft and opens a multipart upload in storage, then signs part URLs (`POST /videos/{public_id}/upload/part-urls`) that the client uses to send the bytes straight to storage, and reports which parts arrived (`GET /videos/{public_id}/upload`). The file never passes through the API.

## Test Scenarios

### 1. POST /videos

**Setup:** `beforeEach` cleans videos, channels and users; the AppModule is bootstrapped with the global pipes and filters of `main.ts`; a confirmed user is registered and logged in to obtain an access token.

#### 1.1. starts-upload-as-draft

**Covers AC:** #1
**Source:** auto
**Last sync:** 2026-12-12T20:55:00Z

**Steps:**
  1. POST /videos with a valid title, filename `clip.mp4`, content_type `video/mp4` and size 1048576
    - expect: 201 with `public_id` of 11 characters, `status` `draft`, `upload.part_size` 67108864 and `upload.part_count` 1
    - expect: the `videos` row exists with status `draft`, the caller's channel and a non-null `upload_id`

#### 1.2. accepts-ten-gibibytes

**Covers AC:** #1
**Source:** auto
**Last sync:** 2026-12-12T20:55:00Z

**Steps:**
  1. POST /videos with size 10737418240
    - expect: 201 with `upload.part_count` 160

#### 1.3. rejects-invalid-body

**Covers AC:** #2
**Source:** auto
**Last sync:** 2026-12-12T20:55:00Z

**Steps:**
  1. POST /videos with size 10737418241
    - expect: 400 with `error` `VALIDATION_ERROR`
  2. POST /videos with content_type `application/pdf`
    - expect: 400 with `error` `VALIDATION_ERROR`

#### 1.4. requires-authentication

**Covers AC:** #3
**Source:** auto
**Last sync:** 2026-12-12T20:55:00Z

**Steps:**
  1. POST /videos without an Authorization header
    - expect: 401

### 2. POST /videos/{public_id}/upload/part-urls and GET /videos/{public_id}/upload

**Setup:** as group 1, plus one draft started by the logged-in user.

#### 2.1. signs-part-url-and-reports-uploaded-part

**Covers AC:** #1
**Source:** auto
**Last sync:** 2026-12-12T20:55:00Z

**Steps:**
  1. POST /videos/{public_id}/upload/part-urls with `part_numbers: [1]`
    - expect: 200 with one entry for part 1 and an `expires_at` in the future
  2. PUT the bytes to the returned `url`
    - expect: the storage answers 200
  3. GET /videos/{public_id}/upload
    - expect: 200 with `uploaded_parts` containing part 1 and its size

#### 2.2. rejects-part-above-part-count

**Covers AC:** #1
**Source:** auto
**Last sync:** 2026-12-12T20:55:00Z

**Steps:**
  1. POST /videos/{public_id}/upload/part-urls with `part_numbers: [2]` for a 1-part upload
    - expect: 400 with `error` `INVALID_PART_NUMBER`

#### 2.3. denies-another-user

**Covers AC:** #4
**Source:** auto
**Last sync:** 2026-12-12T20:55:00Z

**Steps:**
  1. A second user calls POST /videos/{public_id}/upload/part-urls on the first user's draft
    - expect: 403 with `error` `VIDEO_ACCESS_DENIED`
  2. GET /videos/{unknown}/upload
    - expect: 404 with `error` `VIDEO_NOT_FOUND`

#### 2.4. videos-routes-use-their-own-rate-limit

**Covers AC:** #5
**Source:** auto
**Last sync:** 2026-12-12T20:55:00Z

**Steps:**
  1. Call GET /videos/{public_id}/upload 11 times in a row
    - expect: every answer is 200 (the 10 req/min auth limit does not apply)
