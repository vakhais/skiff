SELECT m.id, m.name, m.team, count(t.id) AS total,
       count(t.id) FILTER (WHERE t.state='done') AS completed
FROM members m LEFT JOIN tasks t ON t.owner_id=m.id
GROUP BY m.id ORDER BY completed DESC, m.id LIMIT 20;
