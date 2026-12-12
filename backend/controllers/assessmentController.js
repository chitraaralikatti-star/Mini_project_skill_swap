import crypto from 'crypto';
import Certificate from '../models/Certificate.js';
import User from '../models/User.js';

export const QUESTION_BANKS = {
  python: [
    {
      id: 1,
      question: 'Which of the following is a mutable built-in collection in Python?',
      options: ['Tuple', 'List', 'String', 'Frozenset'],
      correctIndex: 1,
      explanation: 'Lists in Python are mutable sequences that can be modified in-place.',
    },
    {
      id: 2,
      question: 'What is the time complexity of looking up a key in an average Python dictionary?',
      options: ['O(1)', 'O(n)', 'O(log n)', 'O(n^2)'],
      correctIndex: 0,
      explanation: 'Python dictionaries are implemented as hash tables with O(1) average lookup time.',
    },
    {
      id: 3,
      question: 'How do you define a generator function in Python?',
      options: [
        'By using the return keyword inside a loop',
        'By using the yield keyword instead of return',
        'By inheriting from collections.Generator',
        'By decorating with @generator',
      ],
      correctIndex: 1,
      explanation: 'Using the yield keyword turns a standard function into a Python generator function.',
    },
    {
      id: 4,
      question: 'What does the *args parameter syntax allow in a Python function definition?',
      options: [
        'Passing arbitrary keyword arguments as a dictionary',
        'Passing a variable number of non-keyword positional arguments as a tuple',
        'Passing pointer addresses to the memory stack',
        'Specifying default values for mandatory arguments',
      ],
      correctIndex: 1,
      explanation: '*args captures extra positional arguments as a tuple.',
    },
    {
      id: 5,
      question: 'Which standard library module is used for regular expressions in Python?',
      options: ['regex_match', 're', 'pyregex', 'string.re'],
      correctIndex: 1,
      explanation: 'The built-in re module provides regular expression matching operations.',
    },
  ],
  javascript: [
    {
      id: 1,
      question: 'What is the output of typeof null in JavaScript?',
      options: ['"null"', '"undefined"', '"object"', '"boolean"'],
      correctIndex: 2,
      explanation: 'typeof null returning "object" is a historic JavaScript implementation quirk.',
    },
    {
      id: 2,
      question: 'Which React Hook is primarily used for managing component side-effects?',
      options: ['useState', 'useContext', 'useEffect', 'useReducer'],
      correctIndex: 2,
      explanation: 'useEffect handles side-effects like data fetching, subscriptions, and DOM updates.',
    },
    {
      id: 3,
      question: 'What does Promise.all() do when any one of the input promises rejects?',
      options: [
        'Waits for all promises and ignores the rejected one',
        'Immediately rejects with the reason of the first promise that rejected',
        'Returns null for the failed item and resolves the others',
        'Retries the rejected promise automatically up to 3 times',
      ],
      correctIndex: 1,
      explanation: 'Promise.all fails-fast and rejects as soon as any promise rejects.',
    },
    {
      id: 4,
      question: 'What is the key difference between let and const in modern JavaScript (ES6+)?',
      options: [
        'let is function-scoped while const is block-scoped',
        'const cannot be reassigned after declaration; let can be reassigned',
        'const values are strictly immutable in deep object graphs',
        'let is hoisted without temporal dead zone; const is not',
      ],
      correctIndex: 1,
      explanation: 'const identifiers cannot be reassigned, whereas let bindings can be updated.',
    },
    {
      id: 5,
      question: 'How do you prevent a form submit event from reloading the web page?',
      options: ['event.stopPropagation()', 'event.preventDefault()', 'event.stopImmediate()', 'return false;'],
      correctIndex: 1,
      explanation: 'event.preventDefault() tells the browser not to execute the default submit behavior.',
    },
  ],
  java: [
    {
      id: 1,
      question: 'Which principle of OOP allows a class to inherit members from another class in Java?',
      options: ['Encapsulation', 'Inheritance', 'Polymorphism', 'Abstraction'],
      correctIndex: 1,
      explanation: 'Inheritance allows a subclass to inherit attributes and methods using extends.',
    },
    {
      id: 2,
      question: 'Which Java memory area stores objects created at runtime via the new operator?',
      options: ['Stack Memory', 'Heap Memory', 'Program Counter Register', 'Native Method Stack'],
      correctIndex: 1,
      explanation: 'Java objects are dynamically allocated in the JVM Heap Memory.',
    },
    {
      id: 3,
      question: 'Can you instantiate an abstract class in Java directly?',
      options: [
        'Yes, using the new keyword',
        'No, an abstract class cannot be directly instantiated',
        'Yes, but only if it contains zero abstract methods',
        'Yes, if declared inside a static block',
      ],
      correctIndex: 1,
      explanation: 'Abstract classes cannot be instantiated directly; they must be subclassed.',
    },
    {
      id: 4,
      question: 'What interface must a Java class implement to enable iteration via the enhanced for-each loop?',
      options: ['java.util.Iterator', 'java.lang.Iterable', 'java.util.Collection', 'java.io.Serializable'],
      correctIndex: 1,
      explanation: 'Implementing java.lang.Iterable allows an object to be the target of the for-each statement.',
    },
    {
      id: 5,
      question: 'Which collection in Java preserves the insertion order of its elements?',
      options: ['HashSet', 'TreeSet', 'LinkedHashSet', 'HashMap'],
      correctIndex: 2,
      explanation: 'LinkedHashSet maintains a doubly-linked list running through all of its entries.',
    },
  ],
  database: [
    {
      id: 1,
      question: 'What does the ACID acronym stand for in relational database management systems?',
      options: [
        'Accuracy, Consistency, Integrity, Durability',
        'Atomicity, Consistency, Isolation, Durability',
        'Availability, Coherence, Indexes, Distribution',
        'Allocation, Capacity, Isolation, Dependency',
      ],
      correctIndex: 1,
      explanation: 'ACID guarantees Atomicity, Consistency, Isolation, and Durability.',
    },
    {
      id: 2,
      question: 'Which SQL clause is used to filter records resulting from a GROUP BY aggregation?',
      options: ['WHERE', 'HAVING', 'FILTER', 'ORDER BY'],
      correctIndex: 1,
      explanation: 'The HAVING clause filters aggregated groups, while WHERE filters raw rows prior to grouping.',
    },
    {
      id: 3,
      question: 'What type of index is most commonly used by default in relational databases like PostgreSQL and MySQL?',
      options: ['B-Tree Index', 'Bitmap Index', 'Hash Index', 'Full-Text Index'],
      correctIndex: 0,
      explanation: 'B-Tree indexes provide balanced logarithmic lookups, range scans, and ordering.',
    },
    {
      id: 4,
      question: 'What happens to unmatched rows in a LEFT OUTER JOIN query?',
      options: [
        'They are discarded from the output',
        'They are included in the result with NULL values for columns from the right table',
        'They cause a foreign key constraint violation error',
        'They are joined with the first row of the right table',
      ],
      correctIndex: 1,
      explanation: 'LEFT JOIN keeps all left rows and fills unmatched right columns with NULL.',
    },
    {
      id: 5,
      question: 'What is the purpose of database Normalization (1NF, 2NF, 3NF)?',
      options: [
        'To maximize disk space consumption',
        'To eliminate duplicate/redundant data and prevent update anomalies',
        'To encrypt sensitive columns with hash keys',
        'To eliminate the need for primary keys',
      ],
      correctIndex: 1,
      explanation: 'Normalization organizes data to reduce redundancy and ensure logical dependencies.',
    },
  ],
  design: [
    {
      id: 1,
      question: 'What is the primary objective of UX (User Experience) Design?',
      options: [
        'Creating flashy 3D gradient animations',
        'Solving user problems and creating intuitive, frictionless product interactions',
        'Maximizing page advertisement impressions',
        'Writing production backend code',
      ],
      correctIndex: 1,
      explanation: 'UX focuses on user journey, usability, problem-solving, and task completion.',
    },
    {
      id: 2,
      question: 'What WCAG level is the standard accessibility target for public web applications?',
      options: ['WCAG Level A', 'WCAG Level AA', 'WCAG Level AAA', 'WCAG Level Zero'],
      correctIndex: 1,
      explanation: 'WCAG 2.1 Level AA is the industry standard benchmark for accessible web design.',
    },
    {
      id: 3,
      question: 'What is a Design System?',
      options: [
        'A single Photoshop image file containing all website mockups',
        'A unified set of reusable design components, guidelines, and tokens governing product UI',
        'A piece of computer hardware used for graphics rendering',
        'A method of calculating client billing hours',
      ],
      correctIndex: 1,
      explanation: 'A design system standardizes colors, typography, components, and patterns.',
    },
    {
      id: 4,
      question: 'What does "Visual Hierarchy" refer to in interface layout?',
      options: [
        'The chronological sequence of CSS files loaded in the HTML header',
        'The arrangement of elements in a way that implies order of importance to the eye',
        'The hierarchy of company executives approving the design',
        'The resolution of image assets on high-DPI displays',
      ],
      correctIndex: 1,
      explanation: 'Visual hierarchy guides the user eye naturally through scale, contrast, and spacing.',
    },
    {
      id: 5,
      question: 'What is the 60-30-10 color rule commonly applied in UI design?',
      options: [
        '60% accent, 30% primary, 10% background',
        '60% dominant base/neutral, 30% secondary structure, 10% focal accent color',
        '60% red, 30% green, 10% blue',
        '60px font size, 30px margin, 10px padding',
      ],
      correctIndex: 1,
      explanation: 'The 60-30-10 rule balances dominant neutral foundation, secondary, and vibrant accent.',
    },
  ],
};

/**
 * @route   GET /api/assessments/questions
 * @desc    Get assessment questions for a selected skill without answers
 * @access  Private
 */
export const getAssessmentQuestions = async (req, res) => {
  try {
    const skillQuery = req.query.skill || req.query.skillName || 'python';
    const difficulty = req.query.difficulty || 'Intermediate';
    const key = skillQuery.toLowerCase().trim();

    // Find best matching question bank
    let bank = QUESTION_BANKS[key];
    if (!bank) {
      if (key.includes('python')) bank = QUESTION_BANKS.python;
      else if (key.includes('react') || key.includes('script') || key.includes('web')) bank = QUESTION_BANKS.javascript;
      else if (key.includes('java')) bank = QUESTION_BANKS.java;
      else if (key.includes('data') || key.includes('sql')) bank = QUESTION_BANKS.database;
      else if (key.includes('design') || key.includes('ui')) bank = QUESTION_BANKS.design;
      else bank = QUESTION_BANKS.python;
    }

    // Return sanitized questions (exclude correctIndex from student client)
    const sanitizedQuestions = bank.map((q) => ({
      id: q.id,
      question: q.question,
      options: q.options,
    }));

    return res.status(200).json({
      success: true,
      skillName: skillQuery,
      skill: skillQuery,
      difficulty,
      totalQuestions: sanitizedQuestions.length,
      timeLimitMinutes: 15,
      passingScorePercentage: 70,
      questions: sanitizedQuestions,
    });
  } catch (error) {
    console.error('[Get Questions Error]', error);
    return res.status(500).json({
      success: false,
      message: 'Failed to retrieve assessment questions.',
      error: error.message,
    });
  }
};

/**
 * @route   POST /api/assessments/submit
 * @desc    Submit answers, calculate score, and issue verified Certificate if passed
 * @access  Private
 */
export const submitAssessment = async (req, res) => {
  try {
    const { skillName = 'Python Programming', difficulty = 'Intermediate', answers = {} } = req.body;
    const userId = req.user._id;

    const user = await User.findById(userId);
    if (!user) {
      return res.status(404).json({ success: false, message: 'User not found.' });
    }

    const key = skillName.toLowerCase().trim();
    let bank = QUESTION_BANKS[key];
    if (!bank) {
      if (key.includes('python')) bank = QUESTION_BANKS.python;
      else if (key.includes('react') || key.includes('script') || key.includes('web')) bank = QUESTION_BANKS.javascript;
      else if (key.includes('java')) bank = QUESTION_BANKS.java;
      else if (key.includes('data') || key.includes('sql')) bank = QUESTION_BANKS.database;
      else if (key.includes('design') || key.includes('ui')) bank = QUESTION_BANKS.design;
      else bank = QUESTION_BANKS.python;
    }

    let correctCount = 0;
    const questionReview = [];

    // Normalize answers format (supports array of objects, map of id->option, or raw indices)
    const answerMap = {};
    if (Array.isArray(answers)) {
      answers.forEach((ans, idx) => {
        if (typeof ans === 'object' && ans !== null) {
          const qId = ans.questionId !== undefined ? ans.questionId : (idx + 1);
          const opt = ans.selectedOption !== undefined ? ans.selectedOption : ans.answer;
          answerMap[qId] = opt;
          answerMap[idx + 1] = opt;
        } else {
          answerMap[idx + 1] = ans;
        }
      });
    } else if (typeof answers === 'object' && answers !== null) {
      Object.assign(answerMap, answers);
    }

    bank.forEach((q, idx) => {
      const studentAnswer = answerMap[q.id] !== undefined ? answerMap[q.id] : answerMap[idx + 1];
      const parsedAnswer = studentAnswer !== undefined && studentAnswer !== null ? Number(studentAnswer) : -1;
      const isCorrect = parsedAnswer === q.correctIndex;
      if (isCorrect) correctCount++;

      questionReview.push({
        id: q.id,
        question: q.question,
        options: q.options,
        studentAnswerIndex: parsedAnswer,
        correctIndex: q.correctIndex,
        correctAnswer: q.options[q.correctIndex],
        isCorrect,
        explanation: q.explanation,
      });
    });

    const scorePercentage = Math.round((correctCount / bank.length) * 100);
    const passed = scorePercentage >= 70;
    const allowedProficiencies = ['Beginner', 'Intermediate', 'Advanced', 'Mastery'];
    const safeProficiency = allowedProficiencies.includes(difficulty) ? difficulty : 'Intermediate';

    let certificate = null;

    if (passed) {
      const verificationId = `SKILL-CERT-${Date.now().toString(36).toUpperCase()}-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;

      certificate = await Certificate.create({
        user: userId,
        studentName: user.fullName,
        collegeName: user.collegeName,
        skillName,
        proficiency: safeProficiency,
        score: scorePercentage,
        totalQuestions: bank.length,
        verificationId,
        issueDate: new Date(),
        isVerified: true,
      });
    }

    return res.status(200).json({
      success: true,
      score: scorePercentage,
      scorePercentage,
      correctCount,
      totalQuestions: bank.length,
      passed,
      certificate,
      breakdown: questionReview,
      questionReview,
      message: passed
        ? `Congratulations! You passed with ${scorePercentage}% and earned your verified certificate.`
        : `Assessment completed. You scored ${scorePercentage}%. 70% is required to earn a certificate. You may re-attempt anytime!`,
    });
  } catch (error) {
    console.error('[Submit Assessment Error]', error);
    return res.status(500).json({
      success: false,
      message: 'Failed to evaluate assessment.',
      error: error.message,
    });
  }
};

/**
 * @route   GET /api/certificates/my
 * @desc    Get certificates earned by the authenticated student
 * @access  Private
 */
export const getMyCertificates = async (req, res) => {
  try {
    const certificates = await Certificate.find({ user: req.user._id }).sort({ createdAt: -1 });
    return res.status(200).json({
      success: true,
      certificates,
    });
  } catch (error) {
    console.error('[Get Certificates Error]', error);
    return res.status(500).json({
      success: false,
      message: 'Failed to retrieve certificates.',
      error: error.message,
    });
  }
};

/**
 * @route   GET /api/certificates/verify/:id
 * @desc    Public verification of a certificate by verificationId
 * @access  Public
 */
export const verifyCertificate = async (req, res) => {
  try {
    const cert = await Certificate.findOne({ verificationId: req.params.id }).populate(
      'user',
      'fullName collegeName department avatar'
    );

    if (!cert) {
      return res.status(404).json({
        success: false,
        message: 'Invalid certificate verification code. No record found.',
      });
    }

    return res.status(200).json({
      success: true,
      certificate: cert,
      verificationStatus: 'Officially Verified in SkillSwap Academic Registry',
    });
  } catch (error) {
    console.error('[Verify Certificate Error]', error);
    return res.status(500).json({
      success: false,
      message: 'Verification failed.',
      error: error.message,
    });
  }
};
