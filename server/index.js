const express = require('express');
const mysql = require('mysql2');
const cors = require('cors');
const bodyParser = require('body-parser');
const multer = require('multer');
const path = require('path');
const fs = require('fs');
const XLSX = require('xlsx');

const app = express();
const port = 3001;

app.use(cors());
app.use(bodyParser.json());

// Ensure uploads directory exists
const uploadDir = path.join(__dirname, 'uploads');
if (!fs.existsSync(uploadDir)) {
  fs.mkdirSync(uploadDir);
}

// Configure Multer
const storage = multer.diskStorage({
  destination: function (req, file, cb) {
    cb(null, uploadDir)
  },
  filename: function (req, file, cb) {
    const uniqueSuffix = Date.now() + '-' + Math.round(Math.random() * 1E9)
    cb(null, uniqueSuffix + '-' + file.originalname)
  }
})

const upload = multer({ storage: storage });

const db = mysql.createConnection({
  host: 'localhost',
  user: 'root',
  password: 'root', // Replace with your MySQL password
  database: 'insightai'
});

db.connect((err) => {
  if (err) {
    console.error('Error connecting to MySQL:', err);
    return;
  }
  console.log('Connected to MySQL database');
});

// Auth Endpoints
app.post('/api/login', (req, res) => {
  const { email, password } = req.body;
  const query = 'SELECT * FROM users WHERE email = ? AND password = ?';
  db.query(query, [email, password], (err, results) => {
    if (err) return res.status(500).json({ error: err.message });
    if (results.length > 0) {
      const user = results[0];
      // Don't send password back
      const { password, ...userWithoutPassword } = user;
      res.json(userWithoutPassword);
    } else {
      res.status(401).json({ error: 'Invalid credentials' });
    }
  });
});

app.post('/api/signup', (req, res) => {
  const { name, email, password } = req.body;
  const query = 'INSERT INTO users (name, email, password, role) VALUES (?, ?, ?, ?)';
  // Default role is USER. First user created via SQL script is ADMIN.
  db.query(query, [name, email, password, 'USER'], (err, result) => {
    if (err) {
      if (err.code === 'ER_DUP_ENTRY') {
        return res.status(400).json({ error: 'Email already exists' });
      }
      return res.status(500).json({ error: err.message });
    }
    const newUser = { id: result.insertId, name, email, role: 'USER' };
    res.json(newUser);
  });
});

// User Management (Admin)
app.get('/api/users', (req, res) => {
  const query = 'SELECT id, name, email, role, created_at FROM users';
  db.query(query, (err, results) => {
    if (err) return res.status(500).json({ error: err.message });
    res.json(results);
  });
});

app.delete('/api/users/:id', (req, res) => {
  const userId = req.params.id;
  const query = 'DELETE FROM users WHERE id = ?';
  db.query(query, [userId], (err, result) => {
    if (err) return res.status(500).json({ error: err.message });
    res.json({ message: 'User deleted successfully' });
  });
});

// Dashboard Endpoints
app.post('/api/dashboards', (req, res) => {
  const { userId, dashboard } = req.body;

  if (!dashboard) {
    return res.status(400).json({ error: 'Missing dashboard data' });
  }

  const { name, dataModel, chartConfigs } = dashboard;

  const query = 'INSERT INTO dashboards (user_id, name, data_model, chart_configs) VALUES (?, ?, ?, ?)';
  db.query(query, [userId, name, JSON.stringify(dataModel), JSON.stringify(chartConfigs)], (err, result) => {
    if (err) {
      console.error("Save Dashboard DB Error:", err);
      return res.status(500).json({ error: err.message });
    }
    res.json({ id: result.insertId, message: 'Dashboard saved' });
  });
});

app.get('/api/dashboards', (req, res) => {
  const userId = req.query.userId;
  const query = 'SELECT * FROM dashboards WHERE user_id = ? ORDER BY created_at DESC';
  db.query(query, [userId], (err, results) => {
    if (err) return res.status(500).json({ error: err.message });

    const dashboards = results.map(row => ({
      id: row.id.toString(),
      name: row.name,
      date: new Date(row.created_at).toLocaleDateString(),
      dataModel: typeof row.data_model === 'string' ? JSON.parse(row.data_model) : row.data_model,
      chartConfigs: typeof row.chart_configs === 'string' ? JSON.parse(row.chart_configs) : row.chart_configs
    }));
    res.json(dashboards);
  });
});

app.delete('/api/dashboards/:id', (req, res) => {
  const id = req.params.id;
  const query = 'DELETE FROM dashboards WHERE id = ?';
  db.query(query, [id], (err, result) => {
    if (err) return res.status(500).json({ error: err.message });
    res.json({ message: 'Dashboard deleted' });
  });
});

// Admin: Get All Dashboards
app.get('/api/admin/dashboards', (req, res) => {
  const query = `
    SELECT d.*, u.name as user_name 
    FROM dashboards d 
    JOIN users u ON d.user_id = u.id 
    ORDER BY d.created_at DESC
  `;
  db.query(query, (err, results) => {
    if (err) return res.status(500).json({ error: err.message });

    const dashboards = results.map(row => ({
      id: row.id.toString(),
      name: row.name,
      userName: row.user_name,
      date: new Date(row.created_at).toLocaleDateString(),
      dataModel: typeof row.data_model === 'string' ? JSON.parse(row.data_model) : row.data_model,
      chartConfigs: typeof row.chart_configs === 'string' ? JSON.parse(row.chart_configs) : row.chart_configs
    }));
    res.json(dashboards);
  });
});

// File Upload Endpoints
app.post('/api/upload', upload.single('file'), (req, res) => {
  if (!req.file) {
    return res.status(400).json({ error: 'No file uploaded' });
  }

  const { userId } = req.body;
  const { filename, originalname, path: filePath, mimetype, size } = req.file;

  // Log to Excel
  try {
    const logFilePath = path.join(__dirname, '..', 'user file log.xlsx');
    let workbook;

    // 1. Load or Create Workbook
    if (fs.existsSync(logFilePath)) {
      workbook = XLSX.readFile(logFilePath);
    } else {
      workbook = XLSX.utils.book_new();
    }

    const now = new Date();

    // --- Sheet 1: Uploads Log ---
    let uploadsData = [];
    if (workbook.SheetNames.includes('Uploads')) {
      uploadsData = XLSX.utils.sheet_to_json(workbook.Sheets['Uploads']);
    }

    const newUploadRow = {
      'S.No': uploadsData.length + 1,
      'Path': filePath,
      'File Type': mimetype,
      'File name': originalname,
      'Uploaded date': now.toLocaleDateString(),
      'Uploaded time': now.toLocaleTimeString()
    };
    uploadsData.push(newUploadRow);

    const uploadsSheet = XLSX.utils.json_to_sheet(uploadsData);
    if (workbook.SheetNames.includes('Uploads')) {
      workbook.Sheets['Uploads'] = uploadsSheet;
    } else {
      XLSX.utils.book_append_sheet(workbook, uploadsSheet, 'Uploads');
    }

    // --- Sheet 2: File Details Log ---
    // Only process if it's an Excel file that we can read sheets from
    if (mimetype.includes('spreadsheet') || mimetype.includes('excel') || filename.endsWith('.xlsx') || filename.endsWith('.xls')) {
      try {
        const uploadedWorkbook = XLSX.readFile(filePath);
        const sheetNames = uploadedWorkbook.SheetNames;
        const sheetCount = sheetNames.length;

        let fileDetailsData = [];
        if (workbook.SheetNames.includes('File Details')) {
          fileDetailsData = XLSX.utils.sheet_to_json(workbook.Sheets['File Details']);
        }

        // Add a row for EACH sheet in the uploaded file
        sheetNames.forEach(sheetName => {
          const newDetailRow = {
            'S.No': fileDetailsData.length + 1,
            'Path': filePath,
            'File name': originalname,
            'Sheet count': sheetCount,
            'Sheet Name': sheetName
          };
          fileDetailsData.push(newDetailRow);
        });

        const fileDetailsSheet = XLSX.utils.json_to_sheet(fileDetailsData);
        if (workbook.SheetNames.includes('File Details')) {
          workbook.Sheets['File Details'] = fileDetailsSheet;
        } else {
          XLSX.utils.book_append_sheet(workbook, fileDetailsSheet, 'File Details');
        }

      } catch (readErr) {
        console.error("Could not read uploaded file for details:", readErr);
      }
    }

    // Write back to file
    XLSX.writeFile(workbook, logFilePath);
    console.log('Logged upload to Excel:', logFilePath);

  } catch (logErr) {
    console.error("Error logging to Excel:", logErr);
    // Don't fail the request just because logging failed, but log the error
  }

  const query = 'INSERT INTO uploads (user_id, filename, original_name, file_path, mime_type, size) VALUES (?, ?, ?, ?, ?, ?)';
  db.query(query, [userId, filename, originalname, filePath, mimetype, size], (err, result) => {
    if (err) {
      console.error("Upload DB Error:", err);
      return res.status(500).json({ error: err.message });
    }
    res.json({
      message: 'File uploaded successfully',
      file: {
        id: result.insertId,
        filename: filename,
        originalName: originalname,
        path: filePath
      }
    });
  });
});

// Log Configuration Endpoint
app.post('/api/log-config', (req, res) => {
  const { fileName, columns, joinConfigs } = req.body;

  try {
    const logFilePath = path.join(__dirname, '..', 'user file log.xlsx');
    let workbook;

    if (fs.existsSync(logFilePath)) {
      workbook = XLSX.readFile(logFilePath);
    } else {
      workbook = XLSX.utils.book_new();
    }

    const now = new Date();
    let configData = [];

    if (workbook.SheetNames.includes('Configuration Logs')) {
      configData = XLSX.utils.sheet_to_json(workbook.Sheets['Configuration Logs']);
    }

    const joinConfigString = (joinConfigs && joinConfigs.length > 0)
      ? joinConfigs.map(j => `${j.leftTableId}.${j.leftKey} ${j.type} JOIN ${j.rightTableId}.${j.rightKey}`).join('; ')
      : "no join configs";

    const newRow = {
      'S.No': configData.length + 1,
      'File Name': fileName,
      'Date': now.toLocaleDateString(),
      'Time': now.toLocaleTimeString(),
      'Columns': Array.isArray(columns) ? columns.join(', ') : columns,
      'Join Configs': joinConfigString
    };

    configData.push(newRow);
    const newSheet = XLSX.utils.json_to_sheet(configData);

    if (workbook.SheetNames.includes('Configuration Logs')) {
      workbook.Sheets['Configuration Logs'] = newSheet;
    } else {
      XLSX.utils.book_append_sheet(workbook, newSheet, 'Configuration Logs');
    }

    XLSX.writeFile(workbook, logFilePath);
    console.log('Logged configuration to Excel');
    res.json({ message: 'Configuration logged successfully' });

  } catch (err) {
    console.error("Error logging configuration:", err);
    res.status(500).json({ error: 'Failed to log configuration' });
  }
});

// Admin: Get All Uploads
app.get('/api/admin/uploads', (req, res) => {
  const query = `
    SELECT up.*, u.name as user_name, u.email as user_email
    FROM uploads up
    JOIN users u ON up.user_id = u.id
    ORDER BY up.created_at DESC
  `;
  db.query(query, (err, results) => {
    if (err) return res.status(500).json({ error: err.message });
    res.json(results);
  });
});

// Get File Content (for Preview)
app.get('/api/uploads/:id/content', (req, res) => {
  const id = req.params.id;
  const query = 'SELECT * FROM uploads WHERE id = ?';

  db.query(query, [id], (err, results) => {
    if (err) return res.status(500).json({ error: err.message });
    if (results.length === 0) return res.status(404).json({ error: 'File not found' });

    const fileRecord = results[0];
    const filePath = fileRecord.file_path;

    console.log('Reading file:', filePath);
    console.log('File record:', fileRecord);

    try {
      const workbook = XLSX.readFile(filePath);
      console.log('Workbook loaded. Sheet names:', workbook.SheetNames);

      // Read ALL sheets, not just the first one
      const sheets = workbook.SheetNames.map(sheetName => {
        const worksheet = workbook.Sheets[sheetName];
        const jsonData = XLSX.utils.sheet_to_json(worksheet, { header: 1 }); // Array of arrays
        console.log(`Sheet "${sheetName}" has ${jsonData.length} rows`);
        return {
          name: sheetName,
          data: jsonData
        };
      });

      console.log('Sending response with', sheets.length, 'sheets');
      res.json({
        fileName: fileRecord.original_name,
        sheets: sheets
      });
    } catch (readErr) {
      console.error("Error reading file:", readErr);
      res.status(500).json({ error: 'Failed to read file content' });
    }
  });
});

app.listen(port, () => {
  console.log(`Server running on port ${port}`);
});
