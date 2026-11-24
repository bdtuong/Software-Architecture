# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Stack

Vite + React + TypeScript, chosen by the user for the demo frontend.

## Users

Students demonstrating the TMC Attendance Management assignment. One browser view acts as an employee QR display and another as a factory kiosk.

## Product Purpose

Demonstrate a complete local QR scan flow into the implemented Attendance Management backend, including retries and repeat scans, while clearly marking simulated gate passage.

## Operating Context

Runs on localhost beside the existing Express API and PostgreSQL. Camera access is optional; manual QR input supports presentations without a camera.

## Capabilities and Constraints

The demo issues short-lived signed QR codes, accepts scans for a selected factory and gate, displays attendance state/history, and distinguishes a retried request from a new scan with the same QR or an already recorded direction. Demo endpoints are disabled by default and unavailable in production. Real turnstile integration and the independent Identity/Gate services remain outside this implementation.

## Evidence on Hand

The existing attendance API, PostgreSQL schema, and automated tests are in this repository. All sample employees are synthetic.

## Product Principles

- Make scan outcomes unambiguous.
- Never show success before the backend confirms a commit.
- Label simulation boundaries clearly.
- Keep the kiosk usable with keyboard and without a camera.
