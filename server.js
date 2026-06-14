const express = require('express');
const path = require('path');
const mysql = require('mysql2');
const bcrypt = require('bcrypt');
// Membaca file .env jika dijalankan di lokal
require('dotenv').config(); 

const app = express();
// Render akan otomatis mengisi process.env.PORT, jika di lokal pakai 3000
const PORT = process.env.PORT || 3000; 
const saltRounds = 10;

app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

// Konfigurasi Database Dinamis menggunakan Environment Variables
const pool = mysql.createPool({
    host: process.env.DB_HOST,
    user: process.env.DB_USER,
    password: process.env.DB_PASSWORD,
    database: process.env.DB_NAME,
    port: process.env.DB_PORT || 3306,
    waitForConnections: true,
    connectionLimit: 10,
    queueLimit: 0,
    ssl: process.env.DB_SSL === 'true' ? { rejectUnauthorized: false } : null // Diperlukan oleh beberapa cloud database
}).promise();

// Cek Koneksi Database saat Server Menyala
pool.getConnection()
    .then(conn => {
        console.log('Database MySQL Berhasil Terhubung!');
        conn.release();
    })
    .catch(err => {
        console.error('Gagal terhubung ke database:', err.message);
    });

// ==========================================
// USE CASE 1: REGISTRASI AKUN (DENGAN HASHING)
// ==========================================
app.post('/api/register', async (req, res) => {
    const { nama, email, password } = req.body;
    if (!nama || !email || !password) {
        return res.status(400).json({ message: 'Semua field harus diisi!' });
    }
    try {
        const [existingUser] = await pool.execute('SELECT * FROM users WHERE email = ?', [email]);
        if (existingUser.length > 0) {
            return res.status(400).json({ message: 'Email sudah terdaftar!' });
        }

        // Hashing password aman (SKPL Bab 3.5)
        const hashedPassword = await bcrypt.hash(password, saltRounds);

        await pool.execute('INSERT INTO users (nama, email, password) VALUES (?, ?, ?)', [nama, email, hashedPassword]);
        res.status(201).json({ message: 'Registrasi Akun berhasil!' });
    } catch (err) {
        res.status(500).json({ message: 'Terjadi kesalahan server', error: err.message });
    }
});

// ==========================================
// USE CASE 2: LOGIN AUTENTIKASI (VERIFIKASI HASH)
// ==========================================
app.post('/api/login', async (req, res) => {
    const { email, password } = req.body;
    try {
        const [rows] = await pool.execute('SELECT * FROM users WHERE email = ?', [email]);
        if (rows.length === 0) {
            return res.status(401).json({ message: 'Email atau password salah!' });
        }

        const user = rows[0];
        const isPasswordMatch = await bcrypt.compare(password, user.password);
        if (!isPasswordMatch) {
            return res.status(401).json({ message: 'Email atau password salah!' });
        }

        res.status(200).json({ 
            message: 'Login sukses!', 
            user: { id_user: user.id_user, nama: user.nama } 
        });
    } catch (err) {
        res.status(500).json({ message: 'Terjadi kesalahan server', error: err.message });
    }
});

// ==========================================
// USE CASE 3: INPUT MOOD HARIAN API
// ==========================================
app.post('/api/mood', async (req, res) => {
    const { id_user, jenis_mood } = req.body;
    const tanggal = new Date().toISOString().split('T')[0];
    if (!id_user || !jenis_mood) {
        return res.status(400).json({ message: 'Data mood tidak lengkap!' });
    }
    try {
        await pool.execute('INSERT INTO mood (id_user, jenis_mood, tanggal) VALUES (?, ?, ?)', [id_user, jenis_mood, tanggal]);
        res.status(201).json({ message: 'Mood harian berhasil disimpan!' });
    } catch (err) {
        res.status(500).json({ message: 'Terjadi kesalahan server', error: err.message });
    }
});

// ==========================================
// USE CASE 4 & 5: KELOLA TUGAS & DEADLINE API
// ==========================================
app.get('/api/tasks/:id_user', async (req, res) => {
    try {
        const [rows] = await pool.execute('SELECT * FROM tugas WHERE id_user = ?', [req.params.id_user]);
        res.json(rows);
    } catch (err) {
        res.status(500).json({ message: 'Gagal mengambil data tugas', error: err.message });
    }
});

app.post('/api/tasks', async (req, res) => {
    const { id_user, nama_tugas, deadline, kesulitan } = req.body;
    try {
        await pool.execute(
            'INSERT INTO tugas (id_user, nama_tugas, deadline, kesulitan, status) VALUES (?, ?, ?, ?, ?)', 
            [id_user, nama_tugas, deadline, kesulitan, 'Belum Dikerjakan']
        );
        res.status(201).json({ message: 'Tugas berhasil ditambahkan!' });
    } catch (err) {
        res.status(500).json({ message: 'Gagal menambah tugas', error: err.message });
    }
});

app.put('/api/tasks/:id_tugas', async (req, res) => {
    const { status } = req.body;
    try {
        await pool.execute('UPDATE tugas SET status = ? WHERE id_tugas = ?', [status, req.params.id_tugas]);
        res.json({ message: 'Status tugas diperbarui!' });
    } catch (err) {
        res.status(500).json({ message: 'Gagal mengubah status tugas', error: err.message });
    }
});

app.delete('/api/tasks/:id_tugas', async (req, res) => {
    try {
        await pool.execute('DELETE FROM tugas WHERE id_tugas = ?', [req.params.id_tugas]);
        res.json({ message: 'Tugas berhasil dihapus!' });
    } catch (err) {
        res.status(500).json({ message: 'Gagal menghapus tugas', error: err.message });
    }
});

// ==========================================
// USE CASE 6: SMART ALGORITMA REKOMENDASI PRIORITAS
// ==========================================
app.get('/api/recommendations/:id_user', async (req, res) => {
    const id_user = parseInt(req.params.id_user);
    try {
        const [tasks] = await pool.execute("SELECT * FROM tugas WHERE id_user = ? AND status != 'Selesai'", [id_user]);
        const [moodRows] = await pool.execute("SELECT jenis_mood FROM mood WHERE id_user = ? ORDER BY id_mood DESC LIMIT 1", [id_user]);
        const latestMood = moodRows.length > 0 ? moodRows[0].jenis_mood : 'Semangat';

        let sortedTasks = [...tasks];
        const sortByDeadline = (a, b) => new Date(a.deadline) - new Date(b.deadline);

        if (latestMood === 'Semangat') {
            const weight = { 'Sulit': 3, 'Sedang': 2, 'Mudah': 1 };
            sortedTasks.sort((a, b) => weight[b.kesulitan] - weight[a.kesulitan] || sortByDeadline(a, b));
        } else if (latestMood === 'Senang') {
            sortedTasks.sort(sortByDeadline);
        } else if (latestMood === 'Stres') {
            const weight = { 'Mudah': 3, 'Sedang': 2, 'Sulit': 1 };
            sortedTasks.sort((a, b) => weight[b.kesulitan] - weight[a.kesulitan] || sortByDeadline(a, b));
        } else if (latestMood === 'Sedih') {
            sortedTasks.sort(sortByDeadline);
        }

        res.json({ mood: latestMood, recommendations: sortedTasks });
    } catch (err) {
        res.status(500).json({ message: 'Gagal memproses rekomendasi cerdas', error: err.message });
    }
});

app.listen(PORT, () => {
    console.log(`Server MoodStudy+ aktif pada port ${PORT}`);
});