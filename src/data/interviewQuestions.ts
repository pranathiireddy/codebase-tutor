export interface InterviewBankQuestion {
  id: number;
  category: string;
  question: string;
  placeholders: string[];
}

// Excludes the 5 git-log "History and changes" questions (IDs 143-147) because Plupus analyzes single-commit snapshots without .git history.
export const INTERVIEW_QUESTION_BANK: InterviewBankQuestion[] = [
  { id: 1, category: 'Orientation', question: 'Give me an overview of this project. What does it do?', placeholders: [] },
  { id: 2, category: 'Orientation', question: 'Who is the intended user of this app, and what problem does it solve?', placeholders: [] },
  { id: 3, category: 'Orientation', question: 'What is the entry point, and what happens on startup?', placeholders: [] },
  { id: 4, category: 'Orientation', question: 'Explain the folder structure.', placeholders: [] },
  { id: 5, category: 'Orientation', question: 'Which files should I read first to understand this?', placeholders: [] },
  { id: 6, category: 'Orientation', question: 'What are the main modules and how do they connect?', placeholders: [] },
  { id: 7, category: 'Orientation', question: 'What tech stack and frameworks does this project use?', placeholders: [] },
  { id: 8, category: 'Orientation', question: 'What are the core concepts or entities in this codebase?', placeholders: [] },
  { id: 9, category: 'Orientation', question: 'What is the most important file in this project, and why?', placeholders: [] },
  { id: 10, category: 'Orientation', question: 'Describe this project to a new teammate in five sentences.', placeholders: [] },

  { id: 11, category: 'Functions and classes', question: 'What does {function} do, step by step?', placeholders: ['function'] },
  { id: 12, category: 'Functions and classes', question: 'What are the inputs, outputs, and side effects of {function}?', placeholders: ['function'] },
  { id: 13, category: 'Functions and classes', question: 'Who calls {function}, and what breaks if I change it?', placeholders: ['function'] },
  { id: 14, category: 'Functions and classes', question: "What's the difference between {function} and {function_2}?", placeholders: ['function', 'function_2'] },
  { id: 15, category: 'Functions and classes', question: 'What does the {class} class hold, and how is it used?', placeholders: ['class'] },
  { id: 16, category: 'Functions and classes', question: 'Which functions in {file} are the most important?', placeholders: ['file'] },
  { id: 17, category: 'Functions and classes', question: 'What does {function} return in the error case?', placeholders: ['function'] },
  { id: 18, category: 'Functions and classes', question: 'Are there any unused functions or dead code in {file}?', placeholders: ['file'] },
  { id: 19, category: 'Functions and classes', question: 'What helper functions does {function} rely on?', placeholders: ['function'] },
  { id: 20, category: 'Functions and classes', question: 'How is {class} created and where is it used?', placeholders: ['class'] },
  { id: 21, category: 'Functions and classes', question: 'What are the public methods of {class}, and which are internal?', placeholders: ['class'] },
  { id: 22, category: 'Functions and classes', question: 'Which functions have the most callers?', placeholders: [] },

  { id: 23, category: 'Request and data flow', question: 'Trace a request to {endpoint} from start to finish.', placeholders: ['endpoint'] },
  { id: 24, category: 'Request and data flow', question: 'How does data get from the API to the database?', placeholders: [] },
  { id: 25, category: 'Request and data flow', question: 'Where is user input validated?', placeholders: [] },
  { id: 26, category: 'Request and data flow', question: 'How are errors handled and returned to the client?', placeholders: [] },
  { id: 27, category: 'Request and data flow', question: 'List all the endpoints and what each one does.', placeholders: [] },
  { id: 28, category: 'Request and data flow', question: 'What middleware runs on every request?', placeholders: [] },
  { id: 29, category: 'Request and data flow', question: 'How does the response get built for {endpoint}?', placeholders: ['endpoint'] },
  { id: 30, category: 'Request and data flow', question: 'What happens to the data between the controller and the database?', placeholders: [] },
  { id: 31, category: 'Request and data flow', question: 'Where does the request body get parsed and checked?', placeholders: [] },
  { id: 32, category: 'Request and data flow', question: 'Which endpoints change data and which only read it?', placeholders: [] },

  { id: 33, category: 'Database and data', question: 'Explain the schema. How are the tables related?', placeholders: [] },
  { id: 34, category: 'Database and data', question: 'Which queries run when {endpoint} is called?', placeholders: ['endpoint'] },
  { id: 35, category: 'Database and data', question: 'Is there any risk of slow or N+1 queries?', placeholders: [] },
  { id: 36, category: 'Database and data', question: 'What does the {table} table store, and who writes to it?', placeholders: ['table'] },
  { id: 37, category: 'Database and data', question: 'How are migrations handled in this project?', placeholders: [] },
  { id: 38, category: 'Database and data', question: 'Which columns are indexed, and are any missing?', placeholders: [] },
  { id: 39, category: 'Database and data', question: 'Where are transactions used, and where should they be?', placeholders: [] },
  { id: 40, category: 'Database and data', question: 'How is data deleted? Soft delete or hard delete?', placeholders: [] },
  { id: 41, category: 'Database and data', question: 'How does {function} talk to the database?', placeholders: ['function'] },
  { id: 42, category: 'Database and data', question: 'Which tables are touched by {endpoint}?', placeholders: ['endpoint'] },
  { id: 43, category: 'Database and data', question: 'How is the database connection configured and pooled?', placeholders: [] },

  { id: 44, category: 'Authentication and security', question: 'How does login and authentication work?', placeholders: [] },
  { id: 45, category: 'Authentication and security', question: 'Where is authorization checked?', placeholders: [] },
  { id: 46, category: 'Authentication and security', question: 'Where are secrets and config loaded from?', placeholders: [] },
  { id: 47, category: 'Authentication and security', question: 'How are passwords stored?', placeholders: [] },
  { id: 48, category: 'Authentication and security', question: 'How are tokens or sessions created, stored, and expired?', placeholders: [] },
  { id: 49, category: 'Authentication and security', question: 'Is there any place where user input reaches a query or file path unsafely?', placeholders: [] },
  { id: 50, category: 'Authentication and security', question: 'Which endpoints are public and which are protected?', placeholders: [] },
  { id: 51, category: 'Authentication and security', question: 'How does the app protect against common attacks (injection, XSS, CSRF)?', placeholders: [] },
  { id: 52, category: 'Authentication and security', question: 'What sensitive data is logged, if any?', placeholders: [] },
  { id: 53, category: 'Authentication and security', question: 'Are there any hard-coded keys or credentials?', placeholders: [] },
  { id: 54, category: 'Authentication and security', question: 'How does {function} check permissions?', placeholders: ['function'] },

  { id: 55, category: 'Error handling and logging', question: 'How are errors handled across the project?', placeholders: [] },
  { id: 56, category: 'Error handling and logging', question: 'What happens if {function} throws an exception?', placeholders: ['function'] },
  { id: 57, category: 'Error handling and logging', question: 'What does the app log, and where do the logs go?', placeholders: [] },
  { id: 58, category: 'Error handling and logging', question: 'Is there a central error handler?', placeholders: [] },
  { id: 59, category: 'Error handling and logging', question: 'Which errors are returned to users and which are hidden?', placeholders: [] },
  { id: 60, category: 'Error handling and logging', question: 'Where are errors silently swallowed?', placeholders: [] },
  { id: 61, category: 'Error handling and logging', question: 'How would I find the cause of a failed request in the logs?', placeholders: [] },
  { id: 62, category: 'Error handling and logging', question: 'What retries or fallbacks exist when {external_service} fails?', placeholders: ['external_service'] },

  { id: 63, category: 'Configuration and environment', question: 'How is configuration loaded and which environments are supported?', placeholders: [] },
  { id: 64, category: 'Configuration and environment', question: 'Which environment variables does this project need?', placeholders: [] },
  { id: 65, category: 'Configuration and environment', question: 'How do I run this project locally?', placeholders: [] },
  { id: 66, category: 'Configuration and environment', question: 'What changes between development and production?', placeholders: [] },
  { id: 67, category: 'Configuration and environment', question: 'Where are feature flags or settings defined?', placeholders: [] },
  { id: 68, category: 'Configuration and environment', question: 'What happens if a required setting is missing?', placeholders: [] },
  { id: 69, category: 'Configuration and environment', question: 'How are secrets kept out of the code?', placeholders: [] },

  { id: 70, category: 'Dependencies and libraries', question: 'What are the main libraries this project depends on, and why?', placeholders: [] },
  { id: 71, category: 'Dependencies and libraries', question: 'Which dependency is used the most across the code?', placeholders: [] },
  { id: 72, category: 'Dependencies and libraries', question: 'Are there outdated or unused dependencies?', placeholders: [] },
  { id: 73, category: 'Dependencies and libraries', question: 'How does the project use {external_service}?', placeholders: ['external_service'] },
  { id: 74, category: 'Dependencies and libraries', question: 'Where is {library} used in this code?', placeholders: ['library'] },
  { id: 75, category: 'Dependencies and libraries', question: 'Could any dependency be replaced with something simpler?', placeholders: [] },
  { id: 76, category: 'Dependencies and libraries', question: 'Which dependencies are risky to upgrade?', placeholders: [] },

  { id: 77, category: 'Performance', question: 'Where are the likely performance bottlenecks?', placeholders: [] },
  { id: 78, category: 'Performance', question: 'Which endpoints are the slowest or heaviest?', placeholders: [] },
  { id: 79, category: 'Performance', question: 'Is there any caching, and how is it invalidated?', placeholders: [] },
  { id: 80, category: 'Performance', question: 'Are there loops or queries that could get slow with more data?', placeholders: [] },
  { id: 81, category: 'Performance', question: 'What would break first at 100x traffic?', placeholders: [] },
  { id: 82, category: 'Performance', question: 'Where could I add pagination or batching?', placeholders: [] },
  { id: 83, category: 'Performance', question: 'How would I profile {function}?', placeholders: ['function'] },
  { id: 84, category: 'Performance', question: 'Does {function} load too much into memory?', placeholders: ['function'] },

  { id: 85, category: 'Concurrency and async', question: 'How does this project handle concurrent requests?', placeholders: [] },
  { id: 86, category: 'Concurrency and async', question: 'Where is async or threading used?', placeholders: [] },
  { id: 87, category: 'Concurrency and async', question: 'Could two requests update the same {entity} at the same time safely?', placeholders: ['entity'] },
  { id: 88, category: 'Concurrency and async', question: 'Are there any race conditions in {function}?', placeholders: ['function'] },
  { id: 89, category: 'Concurrency and async', question: 'How do background jobs or queues work here?', placeholders: [] },
  { id: 90, category: 'Concurrency and async', question: 'Is {function} safe to call from multiple threads or workers?', placeholders: ['function'] },
  { id: 91, category: 'Concurrency and async', question: 'What happens if a scheduled job runs twice?', placeholders: [] },

  { id: 92, category: 'Testing', question: 'What tests exist, and what do they cover?', placeholders: [] },
  { id: 93, category: 'Testing', question: 'Which parts of the code have no tests?', placeholders: [] },
  { id: 94, category: 'Testing', question: 'How do I run the tests?', placeholders: [] },
  { id: 95, category: 'Testing', question: 'How would I test {function}?', placeholders: ['function'] },
  { id: 96, category: 'Testing', question: 'What should I mock when testing {class}?', placeholders: ['class'] },
  { id: 97, category: 'Testing', question: 'Which bugs are most likely to slip past the current tests?', placeholders: [] },
  { id: 98, category: 'Testing', question: 'What edge cases should I test for {endpoint}?', placeholders: ['endpoint'] },
  { id: 99, category: 'Testing', question: 'Is there a test for the failure path of {function}?', placeholders: ['function'] },

  { id: 100, category: 'Debugging', question: 'Where should I look if {endpoint} returns a 500 error?', placeholders: ['endpoint'] },
  { id: 101, category: 'Debugging', question: 'Where would I add logging to debug {issue}?', placeholders: ['issue'] },
  { id: 102, category: 'Debugging', question: 'Why might {function} return null or an unexpected value?', placeholders: ['function'] },
  { id: 103, category: 'Debugging', question: 'How would I reproduce a bug in {function}?', placeholders: ['function'] },
  { id: 104, category: 'Debugging', question: 'What could cause this error: {error_message}?', placeholders: ['error_message'] },
  { id: 105, category: 'Debugging', question: 'Where could data get corrupted or lost between layers?', placeholders: [] },
  { id: 106, category: 'Debugging', question: 'Which function is the most likely culprit for slow responses?', placeholders: [] },
  { id: 107, category: 'Debugging', question: 'How do I debug this project locally step by step?', placeholders: [] },

  { id: 108, category: 'Refactoring and code quality', question: 'What are the riskiest parts of this code to change?', placeholders: [] },
  { id: 109, category: 'Refactoring and code quality', question: 'What would you refactor first, and why?', placeholders: [] },
  { id: 110, category: 'Refactoring and code quality', question: 'Which functions are too long or do too many things?', placeholders: [] },
  { id: 111, category: 'Refactoring and code quality', question: 'Where is code duplicated?', placeholders: [] },
  { id: 112, category: 'Refactoring and code quality', question: 'Which parts are tightly coupled, and how could I decouple them?', placeholders: [] },
  { id: 113, category: 'Refactoring and code quality', question: 'Are the names in {file} clear and consistent?', placeholders: ['file'] },
  { id: 114, category: 'Refactoring and code quality', question: 'What technical debt does this project have?', placeholders: [] },
  { id: 115, category: 'Refactoring and code quality', question: 'Does this project follow a consistent style and structure?', placeholders: [] },
  { id: 116, category: 'Refactoring and code quality', question: 'What would a cleaner version of {function} look like?', placeholders: ['function'] },

  { id: 117, category: 'Adding features', question: 'How would I add a new endpoint?', placeholders: [] },
  { id: 118, category: 'Adding features', question: 'How would I add a new field to {entity}?', placeholders: ['entity'] },
  { id: 119, category: 'Adding features', question: 'Where would I add a new feature like {feature}?', placeholders: ['feature'] },
  { id: 120, category: 'Adding features', question: 'Which files would I need to change to add {feature}?', placeholders: ['feature'] },
  { id: 121, category: 'Adding features', question: 'How do I add a new database table and wire it in?', placeholders: [] },
  { id: 122, category: 'Adding features', question: 'How would I add authentication to {endpoint}?', placeholders: ['endpoint'] },
  { id: 123, category: 'Adding features', question: 'How would I add pagination to {endpoint}?', placeholders: ['endpoint'] },
  { id: 124, category: 'Adding features', question: 'How would I integrate a new external service?', placeholders: [] },
  { id: 125, category: 'Adding features', question: 'What could break if I change {function}?', placeholders: ['function'] },

  { id: 126, category: 'Architecture and design', question: 'What architecture pattern does this project follow?', placeholders: [] },
  { id: 127, category: 'Architecture and design', question: 'Why might the code be organized this way?', placeholders: [] },
  { id: 128, category: 'Architecture and design', question: 'How are the layers separated, and are the boundaries respected?', placeholders: [] },
  { id: 129, category: 'Architecture and design', question: 'What are the main design patterns used here?', placeholders: [] },
  { id: 130, category: 'Architecture and design', question: 'How do modules depend on each other? Are there cycles?', placeholders: [] },
  { id: 131, category: 'Architecture and design', question: 'What are the strengths and weaknesses of this design?', placeholders: [] },
  { id: 132, category: 'Architecture and design', question: 'How would this design handle more features or more users?', placeholders: [] },
  { id: 133, category: 'Architecture and design', question: 'Which parts of the design are most likely to cause pain later?', placeholders: [] },

  { id: 134, category: 'Diagrams', question: 'Draw the architecture of this project.', placeholders: [] },
  { id: 135, category: 'Diagrams', question: 'Show a class diagram for {module}.', placeholders: ['module'] },
  { id: 136, category: 'Diagrams', question: 'Show a sequence diagram for {endpoint}.', placeholders: ['endpoint'] },
  { id: 137, category: 'Diagrams', question: 'Draw the database relationships.', placeholders: [] },
  { id: 138, category: 'Diagrams', question: 'Show the call graph for {function}.', placeholders: ['function'] },
  { id: 139, category: 'Diagrams', question: 'Draw the data flow from request to response.', placeholders: [] },
  { id: 140, category: 'Diagrams', question: 'Show how modules depend on each other.', placeholders: [] },
  { id: 141, category: 'Diagrams', question: 'Draw the login flow.', placeholders: [] },
  { id: 142, category: 'Diagrams', question: 'Draw what happens when the app starts.', placeholders: [] },

  { id: 148, category: 'Deployment and operations', question: 'How is this project built and deployed?', placeholders: [] },
  { id: 149, category: 'Deployment and operations', question: 'What does the CI pipeline do?', placeholders: [] },
  { id: 150, category: 'Deployment and operations', question: 'How would I run this in Docker?', placeholders: [] },
  { id: 151, category: 'Deployment and operations', question: 'What would I need to monitor in production?', placeholders: [] },
  { id: 152, category: 'Deployment and operations', question: 'How would I roll back a bad release?', placeholders: [] },
  { id: 153, category: 'Deployment and operations', question: 'What would I check before deploying a change to {module}?', placeholders: ['module'] },

  { id: 154, category: 'Learning mode', question: "Explain {function} like I'm new to this language.", placeholders: ['function'] },
  { id: 155, category: 'Learning mode', question: 'What concepts do I need to know to understand {module}?', placeholders: ['module'] },
  { id: 156, category: 'Learning mode', question: 'Explain {concept} using an example from this code.', placeholders: ['concept'] },
  { id: 157, category: 'Learning mode', question: 'Why was {function} written this way and not a simpler way?', placeholders: ['function'] },
  { id: 158, category: 'Learning mode', question: 'What is the difference between {concept} and {concept_2}, as used here?', placeholders: ['concept', 'concept_2'] },
  { id: 159, category: 'Learning mode', question: 'Give me a quiz on {module} to check my understanding.', placeholders: ['module'] },
  { id: 160, category: 'Learning mode', question: 'What are the most important things to remember about this project?', placeholders: [] },
  { id: 161, category: 'Learning mode', question: 'Walk me through {file} like a guided tour.', placeholders: ['file'] },

  { id: 162, category: 'Interview bridge', question: 'What questions might an interviewer ask about {module}?', placeholders: ['module'] },
  { id: 163, category: 'Interview bridge', question: "How would I explain this project's design in two minutes?", placeholders: [] },
  { id: 164, category: 'Interview bridge', question: 'What are the strongest parts of this project to highlight in an interview?', placeholders: [] },
  { id: 165, category: 'Interview bridge', question: 'What weaknesses might an interviewer point out, and how should I answer?', placeholders: [] },
  { id: 166, category: 'Interview bridge', question: 'What tradeoffs did this project make that I should be ready to justify?', placeholders: [] },
  { id: 167, category: 'Interview bridge', question: 'How do I explain {function} clearly to an interviewer?', placeholders: ['function'] },
  { id: 168, category: 'Interview bridge', question: 'What would I do differently if I rebuilt this?', placeholders: [] },
  { id: 169, category: 'Interview bridge', question: 'Which parts of the project show scaling or reliability skills?', placeholders: [] },
  { id: 170, category: 'Interview bridge', question: 'Give me three hard questions about {module} to practice.', placeholders: ['module'] },
];

export interface InterviewQuestionSection {
  category: string;
  questions: InterviewBankQuestion[];
}

export const INTERVIEW_QUESTION_SECTIONS: InterviewQuestionSection[] = (() => {
  const byCategory = new Map<string, InterviewBankQuestion[]>();
  for (const item of INTERVIEW_QUESTION_BANK) {
    const list = byCategory.get(item.category);
    if (list) list.push(item);
    else byCategory.set(item.category, [item]);
  }
  return Array.from(byCategory.entries()).map(([category, questions]) => ({ category, questions }));
})();
