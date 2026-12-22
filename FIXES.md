# FIXES — SP24-BAI-052

## Bug 1: Service request schema syntax error
- File: `src/models/ServiceRequest.js`
- Why it happened: A comma was missing after the priority field, so Node.js could not parse the schema.
- Fix: Added the missing comma so the model loads and the API can start.

## Bug 2: Administrator access bypass
- File: `src/middleware/auth.js`
- Why it happened: The admin check used assignment (=) instead of comparison, which changed every authenticated user's role to admin.
- Fix: Used strict equality (===) to allow only actual administrators.

## Bug 3: Unauthorized request details
- File: `src/routes/requests.js`
- Why it happened: GET /api/requests/:id returned the request without checking its owner.
- Fix: Added the existing owner-or-admin check and return 403 to other students.

## Bug 4: Invalid status transitions
- File: `src/utils/workflow.js`
- Why it happened: The workflow accepted any later status, so a request could skip steps.
- Fix: Require the next status index to be exactly one greater than the current index.

## Bug 5: Incorrect unresolved request statistics
- File: `src/routes/requests.js`
- Why it happened: Filtering out only Resolved requests also counted Closed requests as unresolved.
- Fix: Count only Submitted, Assigned and In Progress requests.

## Bug 6: Password hash exposed in responses
- File: `src/models/User.js`
- Why it happened: The full user document was serialized in authentication responses, including its password hash.
- Fix: Remove the password field when converting a user document to JSON, while keeping password verification working.

## Bug 7: Incorrect and unsafe error responses
- File: `src/middleware/errorHandler.js`
- Why it happened: Mongoose cast and validation errors defaulted to status 500, and error responses exposed internal stack traces.
- Fix: Return 400 for invalid IDs or values and 409 for duplicate emails; keep internal server errors generic and log details only on the server.

## Warning 1: Duplicate email index
- File: `src/models/User.js`
- Why it happened: The unique email index was declared twice, once in the field and again using schema.index().
- Fix: Removed the redundant index declaration while keeping the field's unique constraint.
